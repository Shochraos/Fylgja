import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReadAccount } from '../src/banking/fints/types';
import { LocalStateStore, stateDigest } from '../src/banking/state-store';
import { syncAccount } from '../src/banking/sync';

const window = { accountKey: 'state-test-account', from: '2026-01-01', to: '2026-01-31' } as const;
const stateModule = fileURLToPath(new URL('../src/banking/state-store.ts', import.meta.url));
const syncModule = fileURLToPath(new URL('../src/banking/sync.ts', import.meta.url));
const read: ReadAccount = async () => ({
  kind: 'complete', session: 'fixture-session',
  bookings: [{ bookingDate: '2026-01-11', valueDate: '2026-01-12', entryStatus: 'booked', amountMinor: -155n,
    currency: 'EUR', description: 'unique fixture transaction text', bankReference: 'unique fixture bank reference' }],
  balance: { kind: 'booked', amountMinor: 9_007_199_254_740_993n, currency: 'EUR', observedAt: '2026-01-31' },
});

let scratch: string;
let directory: string;
let store: LocalStateStore;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'finance-state-'));
  directory = join(scratch, 'owned');
  store = new LocalStateStore(directory);
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test('stores private account-bound evidence without raw references, descriptions or row amounts', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete' });
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
  const path = join(directory, 'state.json');
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await readdir(directory)).toEqual(['state.json']);
  const serialized = await readFile(path, 'utf8');
  for (const text of [window.accountKey, 'unique fixture transaction text', 'unique fixture bank reference', '-155']) {
    expect(serialized).not.toContain(text);
  }
  const persisted = JSON.parse(serialized).state;
  expect(persisted.committed.balance.amountMinor).toBe('9007199254740993');
  expect(persisted.committed.rows).toEqual([
    { date: '2026-01-11', fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), reference: expect.stringMatching(/^[0-9a-f]{64}$/), count: 1 },
  ]);
  let called = false;
  expect(await syncAccount(new LocalStateStore(directory), { ...window, accountKey: 'another-account' }, async () => {
    called = true;
    return read(window);
  })).toEqual({ kind: 'failed' });
  expect(called).toBe(false);
  expect(await readFile(path, 'utf8')).toBe(serialized);
});

test('a different process cannot start a reader or clear the breaker while the lock is held', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const first = syncAccount(store, window, async () => {
    entered.resolve();
    await release.promise;
    return read(window);
  });
  try {
    await Promise.race([entered.promise, first.then(() => { throw new Error('Reader never acquired the lock'); })]);
    expect((await stat(join(directory, 'sync.lock'))).mode & 0o777).toBe(0o600);
    const script = `
      import { LocalStateStore } from ${JSON.stringify(stateModule)};
      import { syncAccount } from ${JSON.stringify(syncModule)};
      const store = new LocalStateStore(${JSON.stringify(directory)});
      const window = ${JSON.stringify(window)};
      const sync = await syncAccount(store, window, async () => process.exit(31));
      const reset = await store.resetAuth(window.accountKey);
      console.log(JSON.stringify({ sync, reset }));
    `;
    const child = Bun.spawn([process.execPath, '--eval', script], { stdout: 'pipe', stderr: 'pipe' });
    expect(await new Response(child.stdout).json()).toEqual({ sync: { kind: 'busy' }, reset: { kind: 'busy' } });
    expect(await child.exited).toBe(0);
  } finally {
    release.resolve();
    await first;
  }
  expect(await first).toMatchObject({ kind: 'complete' });
  expect(await syncAccount(new LocalStateStore(directory), window, read)).toMatchObject({ kind: 'complete', added: 0 });
});

test('a lock left by a process that died during a read is never reclaimed automatically', async () => {
  const script = `
    import { LocalStateStore } from ${JSON.stringify(stateModule)};
    import { syncAccount } from ${JSON.stringify(syncModule)};
    await syncAccount(new LocalStateStore(${JSON.stringify(directory)}), ${JSON.stringify(window)}, async () => process.exit(31));
  `;
  const child = Bun.spawn([process.execPath, '--eval', script], { stdout: 'ignore', stderr: 'pipe' });
  expect(await child.exited).toBe(31);
  expect(await readdir(directory)).toEqual(['sync.lock']);
  let called = false;
  expect(await syncAccount(store, window, async () => {
    called = true;
    return read(window);
  })).toEqual({ kind: 'busy' });
  expect(await store.resetAuth(window.accountKey)).toEqual({ kind: 'busy' });
  expect(called).toBe(false);
});

test('failed persistence of an auth rejection leaves the durable lock in place', async () => {
  const path = join(directory, 'state.json');
  expect(await syncAccount(store, window, async () => {
    await mkdir(path, { mode: 0o700 });
    return { kind: 'failed', authRejected: true };
  })).toEqual({ kind: 'failed' });

  expect((await readdir(directory)).sort()).toEqual(['state.json', 'sync.lock']);
  await rm(path, { recursive: true });
  let called = false;
  expect(await syncAccount(new LocalStateStore(directory), window, async () => {
    called = true;
    return read(window);
  })).toEqual({ kind: 'busy' });
  expect(called).toBe(false);
});

test('rejects truncated, tampered and structurally invalid committed state before calling the reader', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete' });
  const path = join(directory, 'state.json');
  const original = await readFile(path, 'utf8');
  const modified = JSON.parse(original);
  modified.state.committed.rows[0].count = 2;
  const badChecksum = JSON.stringify(modified);
  modified.state.committed.rows[0].count = 0;
  const invalidSchema = JSON.stringify({ checksum: stateDigest(modified.state), state: modified.state });

  let called = false;
  for (const badState of [original.slice(0, -2), badChecksum, invalidSchema]) {
    await writeFile(path, badState);
    expect(await syncAccount(store, window, async () => {
      called = true;
      return read(window);
    })).toEqual({ kind: 'failed' });
    expect(await readFile(path, 'utf8')).toBe(badState);
  }
  expect(called).toBe(false);
});

test('refuses loose permissions, symbolic links and an unsafe directory', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete' });
  const path = join(directory, 'state.json');
  const privateBytes = await readFile(path, 'utf8');
  const sentinel = join(scratch, 'sentinel');
  await writeFile(sentinel, privateBytes, { mode: 0o600 });
  let called = false;
  const shouldNotRead: ReadAccount = async () => {
    called = true;
    return read(window);
  };
  await chmod(path, 0o644);
  expect(await syncAccount(store, window, shouldNotRead)).toEqual({ kind: 'failed' });
  await rm(path);
  await symlink(sentinel, path);
  expect(await syncAccount(store, window, shouldNotRead)).toEqual({ kind: 'failed' });
  await chmod(directory, 0o755);
  expect(await syncAccount(store, window, shouldNotRead)).toEqual({ kind: 'failed' });
  const linkedDirectory = join(scratch, 'linked-state');
  await chmod(directory, 0o700);
  await symlink(directory, linkedDirectory);
  expect(await syncAccount(new LocalStateStore(linkedDirectory), window, shouldNotRead)).toEqual({ kind: 'failed' });
  const linkedAncestor = join(scratch, 'linked-parent');
  await symlink(directory, linkedAncestor);
  expect(await syncAccount(new LocalStateStore(join(linkedAncestor, 'nested')), window, shouldNotRead)).toEqual({ kind: 'failed' });
  expect(await readdir(directory)).toEqual(['state.json']);
  const writableAncestor = join(scratch, 'writable-parent');
  await mkdir(writableAncestor);
  await chmod(writableAncestor, 0o777);
  expect(await syncAccount(new LocalStateStore(join(writableAncestor, 'nested')), window, shouldNotRead)).toEqual({ kind: 'failed' });
  expect(await readdir(writableAncestor)).toEqual([]);
  expect(await readFile(sentinel, 'utf8')).toBe(privateBytes);
  expect(called).toBe(false);
});

test('the default uses an absolute XDG state home or the private home fallback', async () => {
  const xdg = join(scratch, 'xdg');
  const script = `
    import { LocalStateStore } from ${JSON.stringify(stateModule)};
    import { syncAccount } from ${JSON.stringify(syncModule)};
    const read = async () => ({ kind: 'failed', authRejected: true });
    for (const xdg of [${JSON.stringify(xdg)}, 'relative/ignored']) {
      process.env.XDG_STATE_HOME = xdg;
      const result = await syncAccount(new LocalStateStore(), ${JSON.stringify(window)}, read);
      if (result.kind !== 'authHalted') process.exit(31);
    }
  `;
  const child = Bun.spawn([process.execPath, '--eval', script], { env: { HOME: scratch }, stdout: 'ignore', stderr: 'pipe' });
  expect(await child.exited).toBe(0);
  for (const base of [xdg, join(scratch, '.local', 'state')]) {
    expect(await readdir(join(base, 'finance-tracker'))).toEqual(['state.json']);
  }
});

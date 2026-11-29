import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReadAccount } from '../src/banking/fints/types';
import { LocalStateStore, stateDigest } from '../src/banking/state-store';
import type { DeliverBatch } from '../src/banking/sync';
import { syncAccount } from '../src/banking/sync';
import { expectSafeDiagnostic } from './fixtures/reason-privacy';

const window = { accountKey: 'state-test-account', from: '2026-01-01', to: '2026-01-31' } as const;
const stateModule = fileURLToPath(new URL('../src/banking/state-store.ts', import.meta.url));
const syncModule = fileURLToPath(new URL('../src/banking/sync.ts', import.meta.url));
const acknowledge = { acknowledgeUnknownOutcome: true } as const;
const read: ReadAccount = async () => ({
  kind: 'complete',
  session: 'fixture-session',
  bookings: [
    {
      bookingDate: '2026-01-11',
      valueDate: '2026-01-12',
      entryStatus: 'booked',
      amountMinor: -155n,
      currency: 'EUR',
      description: 'unique fixture transaction text',
      bankReference: 'unique fixture bank reference',
    },
  ],
  balance: { kind: 'booked', amountMinor: 9_007_199_254_740_993n, currency: 'EUR', observedAt: '2026-01-31' },
});

const discard: DeliverBatch = () => {};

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
  expect(await syncAccount(store, window, read, discard)).toMatchObject({ kind: 'complete' });
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
  const path = join(directory, 'state.json');
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await readdir(directory)).toEqual(['state.json']);
  const serialized = await readFile(path, 'utf8');
  for (const text of [window.accountKey, 'unique fixture transaction text', 'unique fixture bank reference', '-155']) {
    expect(serialized).not.toContain(text);
  }
  const persisted = JSON.parse(serialized).state;
  expect(persisted.version).toBe(2);
  expect(persisted.committed.balance.amountMinor).toBe('9007199254740993');
  expect(persisted.committed.rows).toEqual([
    {
      date: '2026-01-11',
      key: stateDigest(['booking', '2026-01-11', '2026-01-12', '-155', 'EUR']),
      occurrences: [
        {
          text: stateDigest(['text', 'unique fixture bank reference', 'unique fixture transaction text']),
          reference: stateDigest(['reference', 'unique fixture bank reference']),
        },
      ],
    },
  ]);
  let called = false;
  expectSafeDiagnostic(
    await syncAccount(
      new LocalStateStore(directory),
      { ...window, accountKey: 'another-account' },
      async () => {
        called = true;
        return read(window);
      },
      discard,
    ),
  ).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect(called).toBe(false);
  expect(await readFile(path, 'utf8')).toBe(serialized);
});

test('a different process cannot start a reader or clear the breaker while the lock is held', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const first = syncAccount(
    store,
    window,
    async () => {
      entered.resolve();
      await release.promise;
      return read(window);
    },
    discard,
  );
  try {
    await Promise.race([
      entered.promise,
      first.then(() => {
        throw new Error('Reader never acquired the lock');
      }),
    ]);
    expect((await stat(join(directory, 'interrupted-run.json'))).mode & 0o777).toBe(0o600);
    const script = `
      import { LocalStateStore } from ${JSON.stringify(stateModule)};
      import { syncAccount } from ${JSON.stringify(syncModule)};
      const store = new LocalStateStore(${JSON.stringify(directory)});
      const window = ${JSON.stringify(window)};
      const sync = await syncAccount(store, window, async () => process.exit(31), () => {});
      const reset = await store.resetAuth(window.accountKey);
      console.log(JSON.stringify({ sync, reset }));
    `;
    const child = Bun.spawn([process.execPath, '--no-env-file', '--eval', script], { env: {}, stdout: 'pipe', stderr: 'pipe' });
    expect(await new Response(child.stdout).json()).toEqual({ sync: { kind: 'busy' }, reset: { kind: 'busy' } });
    expect(await child.exited).toBe(0);
  } finally {
    release.resolve();
    await first;
  }
  expect(await first).toMatchObject({ kind: 'complete' });
  expect(await syncAccount(new LocalStateStore(directory), window, read, discard)).toMatchObject({ kind: 'complete', added: 0 });
});

async function interruptChild(operation: string, whileHeld: () => Promise<void>) {
  const script = `
    import { LocalStateStore } from ${JSON.stringify(stateModule)};
    import { syncAccount } from ${JSON.stringify(syncModule)};
    const store = new LocalStateStore(${JSON.stringify(directory)});
    const window = ${JSON.stringify(window)};
    const hold = async () => {
      process.stdout.write('1');
      await new Promise(() => setInterval(() => {}, 1000));
    };
    ${operation}
  `;
  const child = Bun.spawn([process.execPath, '--no-env-file', '--eval', script], { env: {}, stdout: 'pipe', stderr: 'inherit' });
  const output = child.stdout.getReader();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const ready = await Promise.race([
      output.read(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Child never acquired the lock')), 2000);
      }),
    ]);
    expect(new TextDecoder().decode(ready.value)).toBe('1');
    await whileHeld();
  } finally {
    clearTimeout(timeout);
    child.kill('SIGKILL');
    await child.exited;
    output.releaseLock();
  }
  expect(child.signalCode).toBe('SIGKILL');
}

test('a leftover marker reports recoveryRequired, not busy', async () => {
  await interruptChild('await syncAccount(store, window, hold, () => {});', async () => {});

  let called = false;
  const sync = await syncAccount(
    store,
    window,
    async () => {
      called = true;
      return read(window);
    },
    discard,
  );
  const reset = await store.resetAuth(window.accountKey);
  expectSafeDiagnostic(sync);
  expectSafeDiagnostic(reset);
  expect({ sync, reset }).toEqual({
    sync: { kind: 'recoveryRequired', reason: 'interruptedRun' },
    reset: { kind: 'recoveryRequired', reason: 'interruptedRun' },
  });
  expect(called).toBe(false);
});

test('a killed reader requires deliberate recovery and a separate auth reset before replay', async () => {
  const twins: ReadAccount = async (request, session) => {
    expect(session).toBeUndefined();
    const result = await read(request);
    if (result.kind !== 'complete') throw new Error('Fixture did not complete');
    return { ...result, bookings: [...result.bookings, ...result.bookings] };
  };
  expect(await syncAccount(store, window, twins, discard)).toMatchObject({ kind: 'complete', added: 2 });
  const path = join(directory, 'state.json');
  const before = await readFile(path, 'utf8');
  const noRead: ReadAccount = async () => {
    throw new Error('Reader must not be called');
  };
  await interruptChild('await syncAccount(store, window, hold, () => {});', async () => {
    expectSafeDiagnostic(await syncAccount(store, window, noRead, discard)).toEqual({ kind: 'busy' });
    expectSafeDiagnostic(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'busy' });
  });
  expectSafeDiagnostic(await syncAccount(store, window, noRead, discard)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expectSafeDiagnostic(await store.resetAuth(window.accountKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expectSafeDiagnostic(await store.recoverInterruptedRun('different-account', acknowledge)).toEqual({
    kind: 'failed',
    reason: 'accountKeyMismatch',
  });
  const noAcknowledgement = JSON.parse('{"acknowledgeUnknownOutcome":false}');
  expectSafeDiagnostic(await store.recoverInterruptedRun(window.accountKey, noAcknowledgement)).toEqual({
    kind: 'failed',
    reason: 'recoveryAcknowledgementRequired',
  });
  expect(await readFile(path, 'utf8')).toBe(before);

  const recoveries = await Promise.all(
    [store, new LocalStateStore(directory)].map((candidate) => candidate.recoverInterruptedRun(window.accountKey, acknowledge)),
  );
  expect(recoveries.filter(({ kind }) => kind === 'recovered')).toHaveLength(1);
  expect(recoveries.every(({ kind }) => kind === 'recovered' || kind === 'busy' || kind === 'notNeeded')).toBe(true);
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'notNeeded' });
  expect(JSON.parse(await readFile(path, 'utf8')).state).toEqual({ ...JSON.parse(before).state, authHalted: true });
  expectSafeDiagnostic(await syncAccount(store, window, noRead, discard)).toEqual({ kind: 'authHalted' });
  expect(await store.resetAuth(window.accountKey)).toEqual({ kind: 'reset' });
  expect(await syncAccount(store, window, twins, discard)).toMatchObject({ kind: 'complete', added: 0 });
});

test('recovery restores the previous checkpoint after a killed run replaced the state file', async () => {
  expect(await syncAccount(store, window, read, discard)).toMatchObject({ kind: 'complete', added: 1 });
  const path = join(directory, 'state.json');
  const before = JSON.parse(await readFile(path, 'utf8')).state;
  await interruptChild(
    `
    await store.withAccount(window.accountKey, async ({ state, commit }) => {
      await commit({ ...state, committed: { ...state.committed, through: '2026-02-01', rows: [] } });
      await hold();
    });
  `,
    async () => {
      expect(JSON.parse(await readFile(path, 'utf8')).state.committed.through).toBe('2026-02-01');
    },
  );
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'recovered' });
  expect(JSON.parse(await readFile(path, 'utf8')).state).toEqual({ ...before, authHalted: true });
});

test('failed persistence of an auth rejection leaves the interrupted-run marker in place', async () => {
  const path = join(directory, 'state.json');
  expect(
    await syncAccount(
      store,
      window,
      async () => {
        await mkdir(path, { mode: 0o700 });
        return { kind: 'failed', authRejected: true, reason: 'loginRejected' };
      },
      discard,
    ),
  ).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });

  expect((await readdir(directory)).sort()).toEqual(['interrupted-run.json', 'state.json']);
  await rm(path, { recursive: true });
  let called = false;
  expect(
    await syncAccount(
      new LocalStateStore(directory),
      window,
      async () => {
        called = true;
        return read(window);
      },
      discard,
    ),
  ).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(called).toBe(false);
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'recovered' });
  expectSafeDiagnostic(await syncAccount(store, window, read, discard)).toEqual({ kind: 'authHalted' });
});

test('an interruption during an auth reset cannot clear the previous rejection', async () => {
  expectSafeDiagnostic(
    await syncAccount(store, window, async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' }), discard),
  ).toEqual({ kind: 'authHalted', reason: 'loginRejected' });
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'notNeeded' });
  expectSafeDiagnostic(await syncAccount(store, window, read, discard)).toEqual({ kind: 'authHalted' });
  expect(
    await store.withAccount(window.accountKey, async ({ state, commit }) => {
      await commit({ ...state, authHalted: false });
      throw new Error('Synthetic failure after writing replacement');
    }),
  ).toEqual({ kind: 'failed', reason: 'unexpectedError' });
  expectSafeDiagnostic(await syncAccount(store, window, read, discard)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'recovered' });
  expectSafeDiagnostic(await syncAccount(store, window, read, discard)).toEqual({ kind: 'authHalted' });
});

test('recovery leaves an unverifiable run marker and the committed state untouched', async () => {
  expect(await syncAccount(store, window, read, discard)).toMatchObject({ kind: 'complete' });
  const path = join(directory, 'state.json');
  const before = await readFile(path, 'utf8');
  const marker = join(directory, 'interrupted-run.json');
  await writeFile(marker, '', { mode: 0o600, flag: 'wx' });
  expectSafeDiagnostic(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({
    kind: 'failed',
    reason: 'stateUnreadable',
  });
  expectSafeDiagnostic(await syncAccount(store, window, read, discard)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(await readFile(path, 'utf8')).toBe(before);
  expect(await readFile(marker, 'utf8')).toBe('');
});

test('a version 1 state file is refused', async () => {
  const state = {
    version: 1,
    account: stateDigest(['account', window.accountKey]),
    authHalted: false,
    session: 'legacy-session',
    committed: {
      window: { from: window.from, to: window.to },
      through: window.to,
      rows: [{ date: '2026-01-11', fingerprint: stateDigest(['legacy-fingerprint']), reference: null, count: 1 }],
      balance: { amountMinor: '0', currency: 'EUR', observedAt: window.to },
    },
  };
  await mkdir(directory, { mode: 0o700 });
  const path = join(directory, 'state.json');
  const legacy = JSON.stringify({ checksum: stateDigest(state), state });
  await writeFile(path, legacy, { mode: 0o600 });

  let called = false;
  const result = await syncAccount(
    store,
    window,
    async () => {
      called = true;
      return { kind: 'actionRequired', reason: 'approvalRequired' };
    },
    discard,
  );
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'stateVersionUnsupported' });
  expect(called).toBe(false);
  expect(await readdir(directory)).toEqual(['state.json']);
  expect(await readFile(path, 'utf8')).toBe(legacy);
});

test('rejects truncated, tampered and structurally invalid committed state before calling the reader', async () => {
  expect(await syncAccount(store, window, read, discard)).toMatchObject({ kind: 'complete' });
  const path = join(directory, 'state.json');
  const original = await readFile(path, 'utf8');
  const { state, checksum } = JSON.parse(original);
  expect(state.version).toBe(2);
  const [row] = state.committed.rows;
  const [occurrence] = row.occurrences;
  const withRows = (rows: unknown[]) => ({ ...state, committed: { ...state.committed, rows } });
  const badChecksum = JSON.stringify({
    checksum,
    state: withRows([{ ...row, occurrences: [{ ...occurrence, text: stateDigest('tampered') }] }]),
  });
  const invalidRows = [
    [row, row],
    [{ ...row, date: '2026-02-01' }],
    [{ ...row, key: 'invalid' }],
    [{ ...row, extra: true }],
    [{ ...row, occurrences: [] }],
    [{ ...row, occurrences: [{ ...occurrence, text: null }] }],
    [{ ...row, occurrences: [{ ...occurrence, reference: 'invalid' }] }],
    [{ ...row, occurrences: [{ ...occurrence, extra: true }] }],
  ];
  const invalidStates = invalidRows.map((rows) => {
    const invalid = withRows(rows);
    return JSON.stringify({ checksum: stateDigest(invalid), state: invalid });
  });

  let called = false;
  for (const badState of [original.slice(0, -2), badChecksum, ...invalidStates]) {
    await writeFile(path, badState);
    expectSafeDiagnostic(
      await syncAccount(
        store,
        window,
        async () => {
          called = true;
          return read(window);
        },
        discard,
      ),
    ).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
    expect(await readFile(path, 'utf8')).toBe(badState);
  }
  expect(called).toBe(false);
});

test('refuses loose permissions, symbolic links and an unsafe directory', async () => {
  expect(await syncAccount(store, window, read, discard)).toMatchObject({ kind: 'complete' });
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
  expectSafeDiagnostic(await syncAccount(store, window, shouldNotRead, discard)).toEqual({ kind: 'failed', reason: 'statePathUnsafe' });
  await rm(path);
  await symlink(sentinel, path);
  expectSafeDiagnostic(await syncAccount(store, window, shouldNotRead, discard)).toEqual({ kind: 'failed', reason: 'statePathUnsafe' });
  await chmod(directory, 0o755);
  expectSafeDiagnostic(await syncAccount(store, window, shouldNotRead, discard)).toEqual({ kind: 'failed', reason: 'statePathUnsafe' });
  const linkedDirectory = join(scratch, 'linked-state');
  await chmod(directory, 0o700);
  await symlink(directory, linkedDirectory);
  expectSafeDiagnostic(await syncAccount(new LocalStateStore(linkedDirectory), window, shouldNotRead, discard)).toEqual({
    kind: 'failed',
    reason: 'statePathUnsafe',
  });
  const linkedAncestor = join(scratch, 'linked-parent');
  await symlink(directory, linkedAncestor);
  expectSafeDiagnostic(await syncAccount(new LocalStateStore(join(linkedAncestor, 'nested')), window, shouldNotRead, discard)).toEqual({
    kind: 'failed',
    reason: 'statePathUnsafe',
  });
  expect(await readdir(directory)).toEqual(['state.json']);
  const writableAncestor = join(scratch, 'writable-parent');
  await mkdir(writableAncestor);
  await chmod(writableAncestor, 0o777);
  expectSafeDiagnostic(await syncAccount(new LocalStateStore(join(writableAncestor, 'nested')), window, shouldNotRead, discard)).toEqual({
    kind: 'failed',
    reason: 'statePathUnsafe',
  });
  expect(await readdir(writableAncestor)).toEqual([]);
  expect(await readFile(sentinel, 'utf8')).toBe(privateBytes);
  expect(called).toBe(false);
});

test('the default uses an absolute XDG state home or the private home fallback', async () => {
  const xdg = join(scratch, 'xdg');
  const script = `
    import { LocalStateStore } from ${JSON.stringify(stateModule)};
    import { syncAccount } from ${JSON.stringify(syncModule)};
    const read = async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' });
    for (const xdg of [${JSON.stringify(xdg)}, 'relative/ignored']) {
      process.env.XDG_STATE_HOME = xdg;
      const result = await syncAccount(new LocalStateStore(), ${JSON.stringify(window)}, read, () => {});
      if (result.kind !== 'authHalted') process.exit(31);
    }
  `;
  const child = Bun.spawn([process.execPath, '--no-env-file', '--eval', script], {
    env: { HOME: scratch },
    stdout: 'ignore',
    stderr: 'pipe',
  });
  expect(await child.exited).toBe(0);
  for (const base of [xdg, join(scratch, '.local', 'state')]) {
    expect(await readdir(join(base, 'finance-tracker'))).toEqual(['state.json']);
  }
});

test('rejects an invalid account key before creating a state directory', async () => {
  expectSafeDiagnostic(await store.resetAuth(' ')).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expect(await readdir(scratch)).toEqual([]);
});

test('reports an unsupported platform before preparing state', async () => {
  const script = `
    import { LocalStateStore } from ${JSON.stringify(stateModule)};
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const result = await new LocalStateStore(${JSON.stringify(directory)}).resetAuth(${JSON.stringify(window.accountKey)});
    console.log(JSON.stringify(result));
  `;
  const child = Bun.spawnSync([process.execPath, '--no-env-file', '--eval', script], { stdout: 'pipe', stderr: 'pipe' });
  expect(child.exitCode).toBe(0);
  expect(child.stderr.toString()).toBe('');
  expect(child.stdout.toString().trim()).toBe('{"kind":"failed","reason":"platformUnsupported"}');
  expect(await readdir(scratch)).toEqual([]);
});

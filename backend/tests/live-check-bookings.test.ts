import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, lstat, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../src/banking/fints/ing-reader';
import { LocalStateStore } from '../src/banking/state-store';
import { type SyncBatch, syncAccount } from '../src/banking/sync';
import { createBookingsFile } from '../src/live-check/bookings-file';

let scratch: string;
let dataDir: string;
let path: string;

async function collect(scenario: 'initial' | 'repeat', privateDir: string): Promise<SyncBatch> {
  let captured: SyncBatch | undefined;
  const result = await syncAccount(
    new LocalStateStore(privateDir),
    fakeWindow,
    createIngReader(fakeIng, fakeIngBank(scenario).exchange, fakeNow),
    (batch) => {
      captured = batch;
    },
  );
  expect(result.kind).toBe('complete');
  if (captured === undefined) throw new Error('no batch delivered');
  return captured;
}

async function batches(): Promise<{ initial: SyncBatch; repeat: SyncBatch }> {
  const privateDir = await mkdtemp(join(scratch, 'state-'));
  const initial = await collect('initial', privateDir);
  const repeat = await collect('repeat', privateDir);
  return { initial, repeat };
}

async function readDocument(): Promise<{
  version: number;
  accountKey: string;
  balance: { amountMinor: string; currency: string; observedAt: string };
  bookings: { id: string; amountMinor: string; bookingDate: string }[];
}> {
  return JSON.parse(await readFile(path, 'utf8'));
}

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'finance-bookings-'));
  dataDir = await mkdtemp(join(scratch, 'data-'));
  path = join(dataDir, 'bookings.json');
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('createBookingsFile', () => {
  test('creates a private file with every delivered booking', async () => {
    const { initial } = await batches();
    await createBookingsFile(path, 'a')(initial);
    expect((await stat(path)).mode & 0o7777).toBe(0o600);
    const document = await readDocument();
    expect(document.version).toBe(1);
    expect(document.accountKey).toBe('a');
    expect(document.bookings.length).toBe(2);
    expect(document.bookings.map((booking) => booking.amountMinor)).toEqual(['-1234', '-1234']);
    expect(document.balance.currency).toBe('EUR');
    expect(document.bookings.map((booking) => booking.id).sort()).toEqual(initial.bookings.map((booking) => booking.id).sort());
    expect((await readFile(path, 'utf8')).startsWith('{\n  "version": 1,\n')).toBe(true);
  });

  test('sorts by booking date then id', async () => {
    const { repeat } = await batches();
    await createBookingsFile(path, 'a')({ ...repeat, bookings: [...repeat.bookings].reverse() });
    const rows = (await readDocument()).bookings;
    const sorted = [...rows].sort((left, right) =>
      left.bookingDate === right.bookingDate ? (left.id < right.id ? -1 : 1) : left.bookingDate < right.bookingDate ? -1 : 1,
    );
    expect(rows).toEqual(sorted);
  });

  test('upserts by id', async () => {
    const { initial, repeat } = await batches();
    const deliver = createBookingsFile(path, 'a');
    await deliver(initial);
    await deliver(repeat);
    const document = await readDocument();
    expect(document.bookings.length).toBe(3);
    const ids = document.bookings.map((booking) => booking.id);
    for (const booking of initial.bookings) expect(ids).toContain(booking.id);
    const afterRepeat = await readFile(path, 'utf8');
    await deliver(repeat);
    expect(await readFile(path, 'utf8')).toBe(afterRepeat);
  });

  test('keeps optional text only when present', async () => {
    const { initial } = await batches();
    const [first] = initial.bookings;
    if (first === undefined) throw new Error('no booking');
    const { bankReference: _reference, description: _description, ...bare } = first;
    await createBookingsFile(
      path,
      'a',
    )({
      ...initial,
      bookings: [
        { ...bare, id: 'b'.repeat(64) },
        { ...first, bankReference: 'ref', description: 'text', id: 'a'.repeat(64) },
      ],
    });
    const rows: Record<string, unknown>[] = (await readDocument()).bookings;
    expect(rows.some((row) => !('bankReference' in row) && !('description' in row))).toBe(true);
    expect(rows.some((row) => row.bankReference === 'ref' && row.description === 'text')).toBe(true);
  });

  test('refuses a file for another account', async () => {
    const { initial } = await batches();
    await createBookingsFile(path, 'a')(initial);
    const before = await readFile(path, 'utf8');
    await expect(Promise.resolve(createBookingsFile(path, 'b')(initial))).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  describe('refuses a corrupt or unsafe file', () => {
    async function seed(): Promise<{ batch: SyncBatch; text: string }> {
      const { initial } = await batches();
      await createBookingsFile(path, 'a')(initial);
      return { batch: initial, text: await readFile(path, 'utf8') };
    }

    async function expectRefused(text: string, batch: SyncBatch): Promise<void> {
      await expect(Promise.resolve(createBookingsFile(path, 'a')(batch))).rejects.toThrow();
      expect(await readFile(path, 'utf8')).toBe(text);
      expect((await readdir(dataDir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    }

    test('invalid JSON', async () => {
      const { batch } = await seed();
      await writeFile(path, '{ not json', { mode: 0o600 });
      await expectRefused('{ not json', batch);
    });

    test('version 2', async () => {
      const { batch, text } = await seed();
      const changed = text.replace('"version": 1', '"version": 2');
      await writeFile(path, changed);
      await expectRefused(changed, batch);
    });

    test('invalid utf-8', async () => {
      const { batch } = await seed();
      await writeFile(path, Buffer.from([0x7b, 0xff, 0x7d]));
      await expect(Promise.resolve(createBookingsFile(path, 'a')(batch))).rejects.toThrow();
      expect([...(await readFile(path))]).toEqual([0x7b, 0xff, 0x7d]);
    });

    type Mutation = (document: Record<string, unknown>) => unknown;

    function row(document: Record<string, unknown>, index: number): Record<string, unknown> {
      const rows = document.bookings;
      const found: unknown = Array.isArray(rows) ? rows[index] : undefined;
      if (typeof found !== 'object' || found === null) throw new Error('no booking');
      return found as Record<string, unknown>;
    }

    function balance(document: Record<string, unknown>): Record<string, unknown> {
      return document.balance as Record<string, unknown>;
    }

    const mutations: [string, Mutation][] = [
      ['amount with a leading zero', (document) => Object.assign(balance(document), { amountMinor: '01' })],
      ['amount as a number', (document) => Object.assign(row(document, 0), { amountMinor: 5 })],
      ['extra booking field', (document) => Object.assign(row(document, 0), { extra: 1 })],
      ['extra top-level field', (document) => Object.assign(document, { extra: 1 })],
      ['bad booking date', (document) => Object.assign(row(document, 0), { bookingDate: '2026-02-30' })],
      ['missing id', (document) => Reflect.deleteProperty(row(document, 0), 'id')],
      ['duplicate id', (document) => Object.assign(row(document, 1), { id: row(document, 0).id })],
      ['bad currency', (document) => Object.assign(balance(document), { currency: 'eur' })],
    ];

    test.each(mutations)('%s', async (_name, mutate) => {
      const { batch } = await seed();
      const document = await readDocument();
      mutate(document);
      const changed = JSON.stringify(document, null, 2);
      await writeFile(path, changed);
      await chmod(path, 0o600);
      await expectRefused(changed, batch);
    });

    test('a symlink at the path', async () => {
      const { batch, text } = await seed();
      const target = join(dataDir, 'target.json');
      await writeFile(target, text, { mode: 0o600 });
      await rm(path);
      await symlink(target, path);
      await expect(Promise.resolve(createBookingsFile(path, 'a')(batch))).rejects.toThrow();
      expect((await lstat(path)).isSymbolicLink()).toBe(true);
      expect(await readFile(target, 'utf8')).toBe(text);
      expect((await readdir(dataDir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });

    test('mode 0o644', async () => {
      const { batch, text } = await seed();
      await chmod(path, 0o644);
      await expectRefused(text, batch);
      expect((await stat(path)).mode & 0o7777).toBe(0o644);
    });

    test('a directory at the path', async () => {
      const { initial } = await batches();
      await Bun.spawn(['mkdir', path]).exited;
      await expect(Promise.resolve(createBookingsFile(path, 'a')(initial))).rejects.toThrow();
      expect((await stat(path)).isDirectory()).toBe(true);
    });

    test('a pipe at the path', async () => {
      const { initial } = await batches();
      expect((await Bun.spawn(['mkfifo', path]).exited) === 0).toBe(true);
      await expect(Promise.resolve(createBookingsFile(path, 'a')(initial))).rejects.toThrow();
      expect((await stat(path)).isFIFO()).toBe(true);
    });

    test('a file over the size limit', async () => {
      const { initial } = await batches();
      await writeFile(path, Buffer.alloc(16 * 1024 * 1024 + 1, 0x20), { mode: 0o600 });
      await expect(Promise.resolve(createBookingsFile(path, 'a')(initial))).rejects.toThrow();
      expect((await stat(path)).size).toBe(16 * 1024 * 1024 + 1);
    });
  });

  test('refuses a missing directory', async () => {
    const { initial } = await batches();
    await expect(Promise.resolve(createBookingsFile(join(dataDir, 'absent', 'bookings.json'), 'a')(initial))).rejects.toThrow();
  });

  test('refuses an invalid batch without touching the file', async () => {
    const { initial } = await batches();
    await createBookingsFile(path, 'a')(initial);
    const before = await readFile(path, 'utf8');
    const [first] = initial.bookings;
    if (first === undefined) throw new Error('no booking');
    await expect(
      Promise.resolve(createBookingsFile(path, 'a')({ ...initial, bookings: [{ ...first, currency: 'euro' }] })),
    ).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  test('writes atomically', async () => {
    const { initial, repeat } = await batches();
    const deliver = createBookingsFile(path, 'a');
    await deliver(initial);
    expect(await readdir(dataDir)).toEqual(['bookings.json']);
    await deliver(repeat);
    expect(await readdir(dataDir)).toEqual(['bookings.json']);
    await writeFile(path, '{', { mode: 0o600 });
    await expect(Promise.resolve(deliver(repeat))).rejects.toThrow();
    expect(await readdir(dataDir)).toEqual(['bookings.json']);
  });

  test('keeps the old file when the directory is read-only', async () => {
    const { initial, repeat } = await batches();
    const deliver = createBookingsFile(path, 'a');
    await deliver(initial);
    const before = await readFile(path, 'utf8');
    await chmod(dataDir, 0o500);
    try {
      if (process.geteuid?.() !== 0) {
        await expect(Promise.resolve(deliver(repeat))).rejects.toThrow();
        expect(await readFile(path, 'utf8')).toBe(before);
      }
    } finally {
      await chmod(dataDir, 0o700);
    }
    expect(await readdir(dataDir)).toEqual(['bookings.json']);
  });
});

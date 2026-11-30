import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as filesystem from 'node:fs/promises';
import { chmod, lstat, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../src/banking/fints/ing-reader';
import { LocalStateStore } from '../src/banking/state-store';
import { type SyncBatch, type SyncedBooking, syncAccount } from '../src/banking/sync';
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

interface FileBalance {
  amountMinor: string;
  currency: string;
  observedAt: string;
}

interface FileBooking {
  id: string;
  bookingDate: string;
  valueDate: string;
  amountMinor: string;
  currency: string;
  bankReference?: string;
  description?: string;
}

async function readDocument(): Promise<{ version: number; accountKey: string; balance: FileBalance; bookings: FileBooking[] }> {
  return JSON.parse(await readFile(path, 'utf8'));
}

function fileEntry(row: SyncedBooking): FileBooking {
  return {
    id: row.id,
    bookingDate: row.bookingDate,
    valueDate: row.valueDate,
    amountMinor: row.amountMinor.toString(),
    currency: row.currency,
    ...(row.bankReference === undefined ? {} : { bankReference: row.bankReference }),
    ...(row.description === undefined ? {} : { description: row.description }),
  };
}

function fileBalance(batch: SyncBatch): FileBalance {
  const { amountMinor, currency, observedAt } = batch.balance;
  return { amountMinor: amountMinor.toString(), currency, observedAt };
}

function ordered(rows: readonly FileBooking[]): FileBooking[] {
  return [...rows].sort((left, right) => {
    if (left.bookingDate !== right.bookingDate) return left.bookingDate < right.bookingDate ? -1 : 1;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

function tmpNames(): Promise<string[]> {
  return readdir(dataDir).then((names) => names.filter((name) => name.endsWith('.tmp')));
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
    await createBookingsFile(path, 'a')({ ...repeat, newBookings: repeat.bookings, bookings: [...repeat.bookings].reverse() });
    const rows = (await readDocument()).bookings;
    expect(rows).toEqual(ordered(rows));
    expect(rows).toEqual(ordered(repeat.bookings.map(fileEntry)));
  });

  test('upserts by id', async () => {
    const { initial, repeat } = await batches();
    const deliver = createBookingsFile(path, 'a');
    await deliver(initial);
    expect(await readDocument()).toEqual({
      version: 1,
      accountKey: 'a',
      balance: fileBalance(initial),
      bookings: ordered(initial.bookings.map(fileEntry)),
    });
    await deliver(repeat);
    const document = await readDocument();
    expect(document.bookings.length).toBe(3);
    expect(document.balance).toEqual(fileBalance(repeat));
    expect(document.bookings).toEqual(ordered(repeat.bookings.map(fileEntry)));
    for (const booking of initial.bookings) expect(document.bookings).toContainEqual(fileEntry(booking));
    const afterRepeat = await readFile(path, 'utf8');
    await deliver(repeat);
    expect(await readFile(path, 'utf8')).toBe(afterRepeat);
  });

  test('replaces the balance and changed entries of a known id', async () => {
    const { initial } = await batches();
    const [first, second] = initial.bookings;
    if (first === undefined || second === undefined) throw new Error('no booking');
    const deliver = createBookingsFile(path, 'a');
    await deliver(initial);
    const balance = { ...initial.balance, amountMinor: 424_242n, observedAt: '2026-02-01T00:00:00Z' };
    const changed = { ...first, description: 'changed text' };
    await deliver({ ...initial, balance, bookings: [changed] });
    const document = await readDocument();
    expect(document.balance).toEqual({ amountMinor: '424242', currency: balance.currency, observedAt: balance.observedAt });
    expect(document.bookings).toEqual(ordered([fileEntry(changed), fileEntry(second)]));
  });

  test('keeps optional text only when present', async () => {
    const { initial } = await batches();
    const [first, second] = initial.bookings;
    if (first === undefined || second === undefined) throw new Error('no booking');
    const { bankReference: _reference, description: _description, ...bare } = first;
    const full = { ...second, bankReference: 'ref', description: 'text' };
    await createBookingsFile(path, 'a')({ ...initial, bookings: [bare, full] });
    const rows = (await readDocument()).bookings;
    expect(rows).toEqual(ordered([fileEntry(bare), fileEntry(full)]));
    expect(rows.find((row) => row.id === first.id)).toEqual({
      id: first.id,
      bookingDate: first.bookingDate,
      valueDate: first.valueDate,
      amountMinor: first.amountMinor.toString(),
      currency: first.currency,
    });
    expect(rows.find((row) => row.id === second.id)).toMatchObject({ bankReference: 'ref', description: 'text' });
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

    test('invalid utf-8 inside a quoted field', async () => {
      const { batch } = await seed();
      const document = await readDocument();
      const [first] = document.bookings;
      if (first === undefined) throw new Error('no booking');
      first.description = 'MARKER';
      const text = JSON.stringify(document, null, 2);
      expect(new TextDecoder().decode(Buffer.from(text.replace('MARKER', 'a\u{fffd}b')))).toContain('a\u{fffd}b');
      const bytes = Buffer.concat([
        Buffer.from(text.slice(0, text.indexOf('MARKER'))),
        Buffer.from([0x61, 0xff, 0x62]),
        Buffer.from(text.slice(text.indexOf('MARKER') + 6)),
      ]);
      expect(() => JSON.parse(new TextDecoder().decode(bytes))).not.toThrow();
      expect(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes)).toThrow();
      await writeFile(path, bytes, { mode: 0o600 });
      await expect(Promise.resolve(createBookingsFile(path, 'a')(batch))).rejects.toThrow();
      expect(Buffer.compare(await readFile(path), bytes)).toBe(0);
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

  describe('committed bookings', () => {
    test('refuses a replay when the file was deleted', async () => {
      const { initial, repeat } = await batches();
      const deliver = createBookingsFile(path, 'a');
      await deliver(initial);
      await deliver(repeat);
      await rm(path);
      await expect(Promise.resolve(deliver({ ...repeat, newBookings: [] }))).rejects.toThrow();
      expect(await readdir(dataDir)).toEqual([]);
    });

    test('refuses a replay when the file was replaced by an older copy', async () => {
      const { initial, repeat } = await batches();
      const deliver = createBookingsFile(path, 'a');
      await deliver(initial);
      const older = await readFile(path, 'utf8');
      await deliver(repeat);
      await writeFile(path, older, { mode: 0o600 });
      await expect(Promise.resolve(deliver({ ...repeat, newBookings: [] }))).rejects.toThrow();
      expect(await readFile(path, 'utf8')).toBe(older);
      expect(await readdir(dataDir)).toEqual(['bookings.json']);
    });

    test('accepts a replay of the same window with the file intact', async () => {
      const { initial, repeat } = await batches();
      const deliver = createBookingsFile(path, 'a');
      await deliver(initial);
      await deliver(repeat);
      const before = await readFile(path, 'utf8');
      await deliver({ ...repeat, newBookings: [] });
      expect(await readFile(path, 'utf8')).toBe(before);
    });

    test('keeps extra ids that the batch does not mention', async () => {
      const { initial, repeat } = await batches();
      const deliver = createBookingsFile(path, 'a');
      await deliver({ ...repeat, newBookings: repeat.bookings });
      await deliver({ ...initial, newBookings: [] });
      expect((await readDocument()).bookings.length).toBe(3);
    });

    test('does not check bookings that the batch delivers as new', async () => {
      const { initial } = await batches();
      await createBookingsFile(path, 'a')(initial);
      expect((await readDocument()).bookings.length).toBe(2);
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

  test('cleans up and keeps the destination when the rename fails after the temporary file exists', async () => {
    const { initial, repeat } = await batches();
    const deliver = createBookingsFile(path, 'a');
    await deliver(initial);
    const before = await readFile(path);
    const seen: string[][] = [];
    const rename = spyOn(filesystem, 'rename').mockImplementation(async () => {
      seen.push(await readdir(dataDir));
      throw new Error('rename refused');
    });
    let calls = 0;
    try {
      await expect(Promise.resolve(deliver(repeat))).rejects.toThrow();
      calls = rename.mock.calls.length;
    } finally {
      rename.mockRestore();
    }
    expect(calls).toBe(1);
    expect(seen.length).toBe(1);
    expect(seen[0]?.filter((name) => name.endsWith('.tmp')).length).toBe(1);
    expect(Buffer.compare(await readFile(path), before)).toBe(0);
    expect(await readdir(dataDir)).toEqual(['bookings.json']);
    await deliver(repeat);
    expect((await readDocument()).bookings.length).toBe(3);
  });

  test('rejects when closing the bookings file fails after a successful read', async () => {
    const { initial, repeat } = await batches();
    const deliver = createBookingsFile(path, 'a');
    await deliver(initial);
    const before = await readFile(path);
    const original = filesystem.open;
    const open = spyOn(filesystem, 'open').mockImplementation(async (...args: Parameters<typeof original>) => {
      const handle = await original(...args);
      if (args[0] === path) {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          throw new Error('close failed');
        };
      }
      return handle;
    });
    try {
      await expect(Promise.resolve(deliver(repeat))).rejects.toThrow();
    } finally {
      open.mockRestore();
    }
    expect(Buffer.compare(await readFile(path), before)).toBe(0);
    expect(await tmpNames()).toEqual([]);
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

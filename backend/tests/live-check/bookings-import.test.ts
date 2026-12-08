import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { asc } from 'drizzle-orm';
import type { AccountState, AccountStore } from '../../src/banking/account-store';
import { bookingId, bookingMatchKey } from '../../src/banking/booking-identity';
import type { Booking, PendingEntry, ReadAccount } from '../../src/banking/fints/types';
import { syncAccount } from '../../src/banking/sync';
import { importBookings } from '../../src/live-check/bookings-import';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { balanceSnapshots, bankLogins, bookings, closingBalances, syncRuns, syncState } from '../../src/storage/schema';
import { sqlOptions } from '../../src/storage/sql-options';
import { MemoryAccountStore } from '../fixtures/memory-account-store';
import { newKey } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const accountKey = 'import-test-account';
const account = { accountKey, bankCode: '50010517', iban: 'DE02500105170000000000', currency: 'EUR' };

type FileRow = Record<string, unknown>;

interface Harness {
  readonly store: AccountStore;
  state(): Promise<AccountState>;
  runs(): Promise<readonly { readonly result: string | null; readonly added: number | null }[]>;
  snapshots(): Promise<number>;
  closings(): Promise<number>;
  stored(): Promise<string>;
  rejectCommits(): Promise<void>;
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, entry) => (typeof entry === 'bigint' ? `${entry}n` : entry));
}

const coffee: Booking = {
  bookingDate: '2026-01-05',
  valueDate: '2026-01-05',
  amountMinor: -450n,
  currency: 'EUR',
  entryStatus: 'booked',
  description: 'Synthetic coffee',
  bankReference: 'SYNTHETIC-REF-A',
};
const twinOne: Booking = {
  bookingDate: '2026-01-10',
  valueDate: '2026-01-11',
  amountMinor: -999n,
  currency: 'EUR',
  entryStatus: 'booked',
  description: 'Synthetic twin one',
};
const twinTwo: Booking = { ...twinOne, description: 'Synthetic twin two' };
const salary: Booking = {
  bookingDate: '2026-01-20',
  valueDate: '2026-01-20',
  amountMinor: 250000n,
  currency: 'EUR',
  entryStatus: 'booked',
};
const late: Booking = { ...salary, bookingDate: '2026-01-25', valueDate: '2026-01-25', amountMinor: 7n };

const balance = { amountMinor: '123456', currency: 'EUR', observedAt: '2026-01-31T13:00:00+01:00' };

function row(booking: Booking, occurrence: number, key = accountKey): FileRow {
  const { bookingDate, valueDate, amountMinor, currency, bankReference, description } = booking;
  return {
    id: bookingId(key, bookingMatchKey(booking), occurrence),
    bookingDate,
    valueDate,
    amountMinor: amountMinor.toString(),
    currency,
    ...(bankReference === undefined ? {} : { bankReference }),
    ...(description === undefined ? {} : { description }),
  };
}

const standardRows = (key = accountKey) => [row(coffee, 1, key), row(twinOne, 1, key), row(twinTwo, 2, key), row(salary, 1, key)];

function file(bookings: readonly unknown[], overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ version: 1, accountKey, balance, bookings, ...overrides }, null, 2);
}

function reader(bookings: readonly Booking[]): ReadAccount {
  return async (window) => ({
    kind: 'complete',
    session: 'fixture-session',
    bookings,
    pending: [],
    balance: { kind: 'booked', amountMinor: 1n, currency: 'EUR', observedAt: '2026-02-01T00:00:00.000Z' },
    closingBalance: { day: window.to, amountMinor: 1n, currency: 'EUR' },
  });
}

async function readState(store: AccountStore): Promise<AccountState> {
  const result = await store.withAccount(accountKey, null, async ({ state }) => state);
  if (!('committed' in result)) throw new Error(`state unreadable: ${JSON.stringify(result)}`);
  return result;
}

async function withMemory(run: (harness: Harness) => Promise<void>): Promise<void> {
  const store = new MemoryAccountStore(account);
  await run({
    store,
    state: () => readState(store),
    runs: async () => store.data.runs.map((entry) => ({ result: entry.result, added: null })),
    snapshots: async () => store.data.balances.length,
    closings: async () => store.data.closingBalances.length,
    stored: async () => {
      const { authHalted, session } = store.login;
      const { checkpoint, balances } = store.data;
      return serialize({ bookings: [...store.data.bookings.values()], balances, authHalted, session, checkpoint });
    },
    rejectCommits: async () => store.failNextCommit('rejected'),
  });
}

async function withPostgres(run: (harness: Harness) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const key = await newKey();
    const db = openDatabase(database);
    try {
      const store = new PostgresAccountStore(db, key, account);
      expect(await store.withLogin(account.bankCode, async (tx) => tx.state)).toEqual({ authHalted: false, session: null });
      await run({
        store,
        state: () => readState(store),
        runs: () => db.select({ result: syncRuns.result, added: syncRuns.added }).from(syncRuns).orderBy(asc(syncRuns.id)),
        snapshots: async () => (await db.select().from(balanceSnapshots)).length,
        closings: async () => (await db.select().from(closingBalances)).length,
        stored: async () =>
          serialize({
            bookings: await db.select().from(bookings).orderBy(asc(bookings.id)),
            balances: await db.select().from(balanceSnapshots).orderBy(asc(balanceSnapshots.id)),
            state: await db.select().from(syncState),
            login: await db.select().from(bankLogins),
          }),
        rejectCommits: async () => {
          const client = new SQL(sqlOptions(database));
          try {
            await client.unsafe(rejectBookings);
          } finally {
            await client.close();
          }
        },
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

const rejectBookings = `create function test_reject_bookings() returns trigger language plpgsql as $$
  begin raise exception 'synthetic storage failure'; end $$;
  create trigger test_reject_bookings before insert or update on bookings for each row execute function test_reject_bookings();`;

const stores = [
  ['MemoryAccountStore', withMemory, false],
  ['PostgresAccountStore', withPostgres, !databaseAvailable],
] as const;

for (const [name, withStore, skip] of stores) {
  describe.skipIf(skip)(`importBookings into ${name}`, () => {
    test('imports every booking, establishes the checkpoint and saves the balance', async () => {
      await withStore(async ({ store, state, runs }) => {
        expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'imported', added: 4, kept: 0, through: '2026-01-20' });
        const { committed, authHalted, session } = await state();
        expect({ authHalted, session }).toEqual({ authHalted: false, session: null });
        expect(committed?.window).toEqual({ from: '2026-01-05', to: '2026-01-20' });
        expect(committed?.through).toBe('2026-01-20');
        expect(committed?.balance).toEqual({ amountMinor: '123456', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' });
        expect(committed?.rows.map((entry) => [entry.date, entry.occurrences.length])).toEqual([
          ['2026-01-05', 1],
          ['2026-01-10', 2],
          ['2026-01-20', 1],
        ]);
        expect((await runs()).map((entry) => entry.result)).toEqual(['complete']);
      });
    });

    test('a second import of the same file adds nothing', async () => {
      await withStore(async ({ store, state }) => {
        await importBookings(store, file(standardRows()));
        const before = await state();
        expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'imported', added: 0, kept: 4, through: '2026-01-20' });
        expect((await state()).committed?.rows).toEqual(before.committed?.rows ?? []);
      });
    });

    test('takes each occurrence from its stored id, whatever the file order', async () => {
      await withStore(async ({ store }) => {
        const [first, second, third, fourth] = standardRows();
        expect(await importBookings(store, file([fourth, third, second, first]))).toEqual({
          kind: 'imported',
          added: 4,
          kept: 0,
          through: '2026-01-20',
        });
        const result = await syncAccount(
          store,
          { accountKey, from: '2026-01-05', to: '2026-01-20' },
          reader([salary, twinTwo, coffee, twinOne]),
        );
        expect(result.kind).toBe('complete');
        if (result.kind !== 'complete') return;
        expect(result.added).toBe(0);
        expect(new Set(result.bookings.map((booking) => booking.id))).toEqual(new Set(standardRows().map((entry) => String(entry.id))));
      });
    });

    test('a later read over the imported period finds nothing new', async () => {
      await withStore(async ({ store }) => {
        await importBookings(store, file(standardRows()));
        const result = await syncAccount(
          store,
          { accountKey, from: '2026-01-01', to: '2026-01-31' },
          reader([coffee, twinOne, twinTwo, salary]),
        );
        expect(result.kind === 'complete' && result.added).toBe(0);
      });
    });

    test('an import run writes no closing balance, before and after a bank read', async () => {
      await withStore(async ({ store, closings, snapshots }) => {
        expect(await importBookings(store, file(standardRows()))).toMatchObject({ kind: 'imported', added: 4 });
        expect(await snapshots()).toBe(1);
        expect(await closings()).toBe(0);
        const read = await syncAccount(
          store,
          { accountKey, from: '2026-01-01', to: '2026-01-31' },
          reader([coffee, twinOne, twinTwo, salary]),
        );
        expect(read).toMatchObject({ kind: 'complete', added: 0 });
        expect(await closings()).toBe(1);
        expect(await importBookings(store, file(standardRows()))).toMatchObject({ kind: 'imported', added: 0 });
        expect(await closings()).toBe(1);
      });
    });

    test('refuses a file of another account and stores nothing', async () => {
      await withStore(async ({ store, state, runs }) => {
        const other = 'another-account';
        const text = file(standardRows(other), { accountKey: other });
        expect(await importBookings(store, text)).toEqual({ kind: 'refused', reason: 'accountKeyMismatch' });
        expect((await state()).committed).toBeNull();
        expect(await runs()).toEqual([]);
      });
    });

    test('keeps an existing checkpoint, adds the bookings and keeps the newer saved balance', async () => {
      await withStore(async ({ store, state, snapshots }) => {
        const read = await syncAccount(store, { accountKey, from: '2026-01-01', to: '2026-01-31' }, reader([coffee]));
        expect(read.kind).toBe('complete');
        expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'imported', added: 3, kept: 1, through: '2026-01-31' });
        const { committed, session } = await state();
        expect(session).toBe('fixture-session');
        expect(committed?.window).toEqual({ from: '2026-01-01', to: '2026-01-31' });
        expect(committed?.through).toBe('2026-01-31');
        expect(committed?.rows.reduce((count, entry) => count + entry.occurrences.length, 0)).toBe(4);
        expect(committed?.balance).toEqual({ amountMinor: '1', currency: 'EUR', observedAt: '2026-02-01T00:00:00.000Z' });
        expect(await snapshots()).toBe(1);
      });
    });

    test('saves the file balance when it is newer than the saved one', async () => {
      await withStore(async ({ store, state, snapshots }) => {
        await syncAccount(store, { accountKey, from: '2026-01-01', to: '2026-01-31' }, reader([coffee]));
        const newer = { amountMinor: '777', currency: 'EUR', observedAt: '2026-03-01T00:00:00Z' };
        expect(await importBookings(store, file(standardRows(), { balance: newer }))).toEqual({
          kind: 'imported',
          added: 3,
          kept: 1,
          through: '2026-01-31',
        });
        expect((await state()).committed?.balance).toEqual({ amountMinor: '777', currency: 'EUR', observedAt: '2026-03-01T00:00:00.000Z' });
        expect(await snapshots()).toBe(2);
      });
    });

    test('a re-import of the same file writes nothing and adds no snapshot', async () => {
      await withStore(async ({ store, stored, snapshots, runs }) => {
        await importBookings(store, file(standardRows()));
        const before = await stored();
        expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'imported', added: 0, kept: 4, through: '2026-01-20' });
        expect(await stored()).toBe(before);
        expect(await snapshots()).toBe(1);
        expect((await runs()).map((entry) => entry.result)).toEqual(['complete', 'noChange']);
      });
    });

    test('refuses a file that swaps what saved twin ids refer to and writes nothing', async () => {
      await withStore(async ({ store, stored, runs }) => {
        const read = await syncAccount(store, { accountKey, from: '2026-01-01', to: '2026-01-31' }, reader([twinTwo, twinOne]));
        expect(read.kind === 'complete' && read.added).toBe(2);
        const before = await stored();
        expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'refused', reason: 'importConflict' });
        expect(await stored()).toBe(before);
        const last = (await runs()).at(-1)?.result;
        expect(last === 'noChange' || last === 'rejected').toBe(true);
      });
    });

    test('refuses a file that changes the text behind a saved id and writes nothing', async () => {
      await withStore(async ({ store, stored }) => {
        await importBookings(store, file(standardRows()));
        const before = await stored();
        const [first, ...rest] = standardRows();
        const edited = file([{ ...first, description: 'Synthetic coffee edited' }, ...rest]);
        expect(await importBookings(store, edited)).toEqual({ kind: 'refused', reason: 'importConflict' });
        expect(await stored()).toBe(before);
      });
    });

    test('a commit the database rejects finishes the run rejected, writes nothing and needs no recovery', async () => {
      await withStore(async ({ store, stored, runs, state, rejectCommits }) => {
        const before = await stored();
        await rejectCommits();
        expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'refused', reason: 'importRejected' });
        expect(await stored()).toBe(before);
        expect((await runs()).map((entry) => entry.result)).toEqual(['rejected']);
        expect((await state()).committed).toBeNull();
      });
    });

    test('imports amounts at the limits of a signed 64-bit integer', async () => {
      await withStore(async ({ store, state }) => {
        const highest = { ...coffee, amountMinor: 2n ** 63n - 1n };
        const lowest = { ...salary, amountMinor: -(2n ** 63n) };
        expect(await importBookings(store, file([row(highest, 1), row(lowest, 1)]))).toEqual({
          kind: 'imported',
          added: 2,
          kept: 0,
          through: '2026-01-20',
        });
        expect((await state()).committed?.rows.length).toBe(2);
      });
    });

    test('refuses bookings after an existing checkpoint', async () => {
      await withStore(async ({ store, state }) => {
        await importBookings(store, file(standardRows()));
        const before = await state();
        expect(await importBookings(store, file([...standardRows(), row(late, 1)]))).toEqual({ kind: 'refused', reason: 'importInvalid' });
        expect(await state()).toEqual(before);
      });
    });
  });
}

test('a commit whose outcome is lost fails the run and leaves it open for recovery', async () => {
  const store = new MemoryAccountStore(account);
  store.failNextCommit('lost');
  expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expect(store.data.runs.map((entry) => entry.result)).toEqual([null]);
  expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
});

test('an import leaves the pending rows of the last read untouched', async () => {
  const store = new MemoryAccountStore(account);
  const pending: PendingEntry = { bookingDate: '2026-02-01', amountMinor: -42n, currency: 'EUR', description: 'Synthetic pending' };
  const read: ReadAccount = async (window, session) => {
    const result = await reader([coffee])(window, session);
    return result.kind === 'complete' ? { ...result, pending: [pending] } : result;
  };
  expect(await syncAccount(store, { accountKey, from: '2026-01-01', to: '2026-01-31' }, read)).toMatchObject({ kind: 'complete' });
  expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'imported', added: 3, kept: 1, through: '2026-01-31' });
  expect(store.deliveries.at(-1)).not.toHaveProperty('pending');
  expect(store.data.pending).toEqual([pending]);
});

describe('importBookings refuses an invalid file', () => {
  const [first, second, third, fourth] = standardRows();
  const changed = (entry: FileRow | undefined, change: Record<string, unknown>) => ({ ...entry, ...change });
  const cases: readonly (readonly [string, string])[] = [
    ['an id that does not match its booking', file([changed(first, { amountMinor: '-451' }), second, third, fourth])],
    ['an occurrence beyond its group', file([row(coffee, 2), second, third, fourth])],
    ['a tampered id', file([changed(first, { id: 'f'.repeat(64) }), second, third, fourth])],
    ['an id of the wrong account', file([row(coffee, 1, 'another-account'), second, third, fourth])],
    ['a missing first occurrence', file([first, third, fourth])],
    ['a repeated id', file([first, first, second, third, fourth])],
    ['no bookings', file([])],
    ['invalid JSON', '{'],
    ['another version', file(standardRows(), { version: 2 })],
    ['an extra top-level key', file(standardRows(), { extra: true })],
    ['an extra booking key', file([changed(first, { note: 'x' }), second, third, fourth])],
    ['a fractional amount', file([changed(first, { amountMinor: '-4.50' }), second, third, fourth])],
    ['a numeric amount', file([changed(first, { amountMinor: -450 }), second, third, fourth])],
    ['an impossible date', file([changed(first, { bookingDate: '2026-02-30' }), second, third, fourth])],
    ['a balance without observedAt', file(standardRows(), { balance: { amountMinor: '1', currency: 'EUR' } })],
    ['an invalid account key', file(standardRows(), { accountKey: ' ' })],
    ['a booking in another currency', file([row({ ...coffee, currency: 'USD' }, 1), second, third, fourth])],
    ['a balance in another currency', file(standardRows(), { balance: { ...balance, currency: 'USD' } })],
    ['an amount of 10^30', file([row({ ...coffee, amountMinor: 10n ** 30n }, 1), second, third, fourth])],
    ['an amount just above the 64-bit range', file([row({ ...coffee, amountMinor: 2n ** 63n }, 1), second, third, fourth])],
    ['an amount just below the 64-bit range', file([row({ ...coffee, amountMinor: -(2n ** 63n) - 1n }, 1), second, third, fourth])],
    ['a balance outside the 64-bit range', file(standardRows(), { balance: { ...balance, amountMinor: (2n ** 63n).toString() } })],
    ['a NUL character in a description', file([row({ ...coffee, description: 'Synthetic\u0000coffee' }, 1), second, third, fourth])],
    ['a NUL character in a bank reference', file([row({ ...coffee, bankReference: 'SYNTHETIC\u0000REF' }, 1), second, third, fourth])],
  ];

  test.each(cases)('%s', async (_name, text) => {
    const store = new MemoryAccountStore(account);
    expect(await importBookings(store, text)).toEqual({ kind: 'refused', reason: 'importInvalid' });
    expect(store.data.runs).toEqual([]);
    expect(store.data.bookings.size).toBe(0);
  });
});

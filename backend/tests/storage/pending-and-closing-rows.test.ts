import { describe, expect, test } from 'bun:test';
import { asc } from 'drizzle-orm';
import type { Delivery, StoredBooking } from '../../src/banking/account-store';
import type { Booking, ClosingBalance, PendingEntry } from '../../src/banking/fints/types';
import { syncAccount } from '../../src/banking/sync';
import type { Database } from '../../src/storage/database';
import type { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { closingBalances, pendingBookings } from '../../src/storage/schema';
import {
  accountKey,
  balance,
  balanceEvidence,
  big,
  committedState,
  counts,
  delivery,
  first,
  newKey,
  rejectionOf,
  second,
  secondFirst,
  secondKey,
  third,
  window,
  withClient,
  withLoginStore,
  withStore,
} from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const reserved: PendingEntry = {
  bookingDate: '2026-01-30',
  valueDate: '2026-01-31',
  amountMinor: -1999n,
  currency: 'EUR',
  bankReference: 'pending-ref',
  description: 'pending text',
};
const undated: PendingEntry = { valueDate: '2026-02-02', amountMinor: -424_242n, currency: 'EUR' };
const blank: PendingEntry = { bookingDate: '2026-01-29', amountMinor: 0n, currency: 'EUR', description: '', bankReference: '' };
const closing: ClosingBalance = { day: window.to, amountMinor: -big, currency: 'EUR' };
const later: ClosingBalance = { day: window.to, amountMinor: big, currency: 'EUR' };
const rows = [first, second, third];

function rowsDelivery(sent: readonly StoredBooking[], pending: readonly PendingEntry[], closingBalance?: ClosingBalance): Delivery {
  return { ...delivery(sent, 0), pending, ...(closingBalance === undefined ? {} : { closingBalance }) };
}

function pendingRow(entry: PendingEntry, position: number, syncRunId: number) {
  return {
    position,
    syncRunId,
    bookingDate: entry.bookingDate ?? null,
    valueDate: entry.valueDate ?? null,
    amountMinor: entry.amountMinor,
    currency: entry.currency,
    description: entry.description ?? null,
    bankReference: entry.bankReference ?? null,
  };
}

function storedPending(db: Database) {
  return db
    .select({
      position: pendingBookings.position,
      syncRunId: pendingBookings.syncRunId,
      bookingDate: pendingBookings.bookingDate,
      valueDate: pendingBookings.valueDate,
      amountMinor: pendingBookings.amountMinor,
      currency: pendingBookings.currency,
      description: pendingBookings.description,
      bankReference: pendingBookings.bankReference,
    })
    .from(pendingBookings)
    .orderBy(asc(pendingBookings.accountId), asc(pendingBookings.position));
}

function storedClosings(db: Database) {
  return db
    .select({
      syncRunId: closingBalances.syncRunId,
      day: closingBalances.day,
      amountMinor: closingBalances.amountMinor,
      currency: closingBalances.currency,
    })
    .from(closingBalances)
    .orderBy(asc(closingBalances.id));
}

function closingRow(balanceOfDay: ClosingBalance, syncRunId: number) {
  return { syncRunId, day: balanceOfDay.day, amountMinor: balanceOfDay.amountMinor, currency: balanceOfDay.currency };
}

async function commit(store: PostgresAccountStore, sent: Delivery, committedRows: readonly StoredBooking[] = rows, key = accountKey) {
  expect(
    await store.withAccount(key, window, async (tx) => {
      await tx.commit(committedState(committedRows), sent);
      return 'committed';
    }),
  ).toBe('committed');
}

function attempt(store: PostgresAccountStore, sent: Delivery) {
  return store.withAccount(accountKey, window, (tx) => rejectionOf(tx.commit(committedState(rows), sent)));
}

async function withTrigger(database: Parameters<typeof withClient>[0], table: string, body: string, run: () => Promise<void>) {
  await withClient(database, async (sql) => {
    await sql.unsafe(`create function tamper_rows() returns trigger language plpgsql as $$ begin ${body}; return new; end $$`);
    await sql.unsafe(`create trigger tamper_rows before insert on ${table} for each row execute function tamper_rows()`);
  });
  try {
    await run();
  } finally {
    await withClient(database, async (sql) => {
      await sql.unsafe(`drop trigger tamper_rows on ${table}`);
      await sql`drop function tamper_rows`;
    });
  }
}

describe.skipIf(!databaseAvailable)('pending and closing rows in PostgreSQL', () => {
  test('each complete commit stores its pending entries in delivered positions tagged with its run, amounts exact and apart from bookings', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        const pair = [first, second];
        const state = committedState(pair);
        const next = state.committed && {
          ...state,
          committed: { ...state.committed, balance: { ...balanceEvidence, amountMinor: '123' } },
        };
        if (!next) throw new Error('no committed state');
        const commitPending = async (pending: readonly PendingEntry[]) =>
          expect(
            await store.withAccount(accountKey, window, async (tx) => {
              await tx.commit(next, { bookings: pair, balance: { ...balance, amountMinor: 123n }, added: 0, pending });
              return 'committed';
            }),
          ).toBe('committed');
        await commitPending([reserved, undated]);
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1), pendingRow(undated, 2, 1)]);
        await commitPending([undated, blank, reserved]);
        expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 2), pendingRow(blank, 2, 2), pendingRow(reserved, 3, 2)]);
        await commitPending([{ ...undated, amountMinor: big }, { ...reserved, amountMinor: -big }, reserved, undated]);
        const stored = await storedPending(db);
        expect(stored.map((row) => row.amountMinor)).toEqual([big, -big, -1999n, -424_242n]);
        expect(stored.map((row) => row.syncRunId)).toEqual([3, 3, 3, 3]);
        await withClient(database, async (sql) => {
          expect(await sql`select amount_minor::text as amount from pending_bookings order by position`).toEqual([
            { amount: '9007199254740993' },
            { amount: '-9007199254740993' },
            { amount: '-1999' },
            { amount: '-424242' },
          ]);
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 3, states: 1, runs: 3, open: 0 });
          expect(
            await sql`select (select count(*)::int from bookings where amount_minor not in (-155)) as bookings,
              (select count(*)::int from balance_snapshots where amount_minor <> 123) as snapshots`,
          ).toEqual([{ bookings: 0, snapshots: 0 }]);
        });
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(next);
      });
    });
  });

  test('each complete sync adds one closing row tagged with its run, on the window end, amounts exact', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        const purchase: Booking = {
          entryStatus: 'booked',
          bookingDate: '2026-01-11',
          valueDate: '2026-01-11',
          amountMinor: -155n,
          currency: 'EUR',
        };
        const result = await syncAccount(store, { accountKey, ...window }, async (request) => ({
          kind: 'complete',
          bookings: [purchase, purchase],
          pending: [],
          balance,
          closingBalance: { day: request.to, amountMinor: -big, currency: 'EUR' },
          session: 'fixture-session',
        }));
        expect(result).toMatchObject({ kind: 'complete', closingBalance: closing });
        await commit(store, rowsDelivery(rows, [], closing));
        await commit(store, rowsDelivery(rows, [], later));
        expect(await storedClosings(db)).toEqual([closingRow(closing, 1), closingRow(closing, 2), closingRow(later, 3)]);
        await withClient(database, async (sql) => {
          expect(
            await sql`select c.sync_run_id = r.id as same_run, c.day = r.window_to as window_end, c.day::text as day,
              c.amount_minor::text as amount, c.currency, a.account_key
              from closing_balances c join sync_runs r on r.id = c.sync_run_id join accounts a on a.id = c.account_id order by c.id`,
          ).toEqual([
            { same_run: true, window_end: true, day: window.to, amount: '-9007199254740993', currency: 'EUR', account_key: accountKey },
            { same_run: true, window_end: true, day: window.to, amount: '-9007199254740993', currency: 'EUR', account_key: accountKey },
            { same_run: true, window_end: true, day: window.to, amount: '9007199254740993', currency: 'EUR', account_key: accountKey },
          ]);
          expect(await sql`select result from sync_runs order by id`).toEqual([
            { result: 'complete' },
            { result: 'complete' },
            { result: 'complete' },
          ]);
        });
      });
    });
  });

  test('pending rows the database does not read back as delivered reject the commit', async () => {
    const tampering = [
      'new.amount_minor := new.amount_minor + 1',
      "new.currency := 'USD'",
      'new.booking_date := new.booking_date + 1',
      'new.value_date := new.value_date - 1',
      "new.description := new.description || ' changed'",
      'new.bank_reference := upper(new.bank_reference)',
      'new.booking_date := coalesce(new.booking_date, new.value_date)',
      'new.value_date := coalesce(new.value_date, new.booking_date)',
      "new.description := coalesce(new.description, '')",
      "new.bank_reference := coalesce(new.bank_reference, '')",
      "new.description := nullif(new.description, '')",
      'new.position := 4 - new.position',
      'new.position := new.position * 2',
      'return null',
      `if new.position = 1 then insert into pending_bookings (account_id, sync_run_id, position, value_date, amount_minor, currency)
        values (new.account_id, new.sync_run_id, 99, date '2026-02-02', 1, 'EUR'); end if`,
    ];
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commit(store, rowsDelivery(rows, [undated]));
        for (const statement of tampering) {
          await withTrigger(database, 'pending_bookings', statement, async () => {
            expect({ statement, rejection: await attempt(store, rowsDelivery(rows, [reserved, undated, blank])) }).toEqual({
              statement,
              rejection: { reason: 'stateWriteFailed', message: '' },
            });
          });
          expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 1)]);
        }
        await withClient(database, async (sql) => expect(await counts(sql)).toMatchObject({ bookings: 3, snapshots: 1, open: 0 }));
        await commit(store, rowsDelivery(rows, [reserved, undated, blank]));
        const runs = tampering.length + 2;
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, runs), pendingRow(undated, 2, runs), pendingRow(blank, 3, runs)]);
      });
    });
  });

  test('a closing row the database does not read back as delivered rejects the commit', async () => {
    const tampering = ['new.amount_minor := new.amount_minor + 1', "new.currency := 'USD'", 'new.day := new.day - 1', 'return null'];
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commit(store, rowsDelivery(rows, [], closing));
        for (const statement of tampering) {
          await withTrigger(database, 'closing_balances', statement, async () => {
            expect({ statement, rejection: await attempt(store, rowsDelivery(rows, [], later)) }).toEqual({
              statement,
              rejection: { reason: 'stateWriteFailed', message: '' },
            });
          });
          expect(await storedClosings(db)).toEqual([closingRow(closing, 1)]);
        }
        await commit(store, rowsDelivery(rows, [], later));
        expect(await storedClosings(db)).toEqual([closingRow(closing, 1), closingRow(later, tampering.length + 2)]);
      });
    });
  });

  test('a refused pending insert rolls back the commit and keeps the pending rows, the bookings and the checkpoint', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commit(store, rowsDelivery([first, second], [reserved]), [first, second]);
        await withClient(database, async (sql) => {
          await sql`create function refuse_pending() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
          await sql`create trigger refuse_pending before insert on pending_bookings for each row execute function refuse_pending()`;
        });
        expect(await attempt(store, rowsDelivery(rows, [undated], later))).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1)]);
        expect(await storedClosings(db)).toEqual([]);
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first, second]));
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 3, open: 0 });
          expect(await sql`select result from sync_runs order by id`).toEqual([
            { result: 'complete' },
            { result: 'rejected' },
            { result: 'noChange' },
          ]);
        });
      });
    });
  });

  test('pending and closing rows belong to the account that was read, and replacing one account leaves the other', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store, db) => {
        await commit(store, rowsDelivery([first], [reserved], closing), [first]);
        await commit(store, rowsDelivery([secondFirst], [undated, blank], later), [secondFirst], secondKey);
        await commit(store, rowsDelivery([first], []), [first]);
        expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 2), pendingRow(blank, 2, 2)]);
        await withClient(database, async (sql) => {
          expect(await sql`select distinct a.account_key from pending_bookings p join accounts a on a.id = p.account_id`).toEqual([
            { account_key: secondKey },
          ]);
          expect(
            await sql`select a.account_key, c.amount_minor::text as amount from closing_balances c
              join accounts a on a.id = c.account_id order by c.id`,
          ).toEqual([
            { account_key: accountKey, amount: '-9007199254740993' },
            { account_key: secondKey, amount: '9007199254740993' },
          ]);
        });
      });
    });
  });
});

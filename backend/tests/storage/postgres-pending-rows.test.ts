import { describe, expect, test } from 'bun:test';
import { asc } from 'drizzle-orm';
import type { Delivery, StoredBooking } from '../../src/banking/account-store';
import type { PendingEntry } from '../../src/banking/fints/types';
import type { Database } from '../../src/storage/database';
import type { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { pendingBookings } from '../../src/storage/schema';
import {
  accountKey,
  balance,
  balanceEvidence,
  big,
  booking,
  committedState,
  counts,
  delivery,
  first,
  halt,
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

function pendingDelivery(rows: readonly StoredBooking[], pending: readonly PendingEntry[], added = 0): Delivery {
  return { ...delivery(rows, added), pending };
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

async function commitPending(
  store: PostgresAccountStore,
  pending: readonly PendingEntry[],
  rows = [first, second, third],
  key = accountKey,
) {
  expect(
    await store.withAccount(key, window, async (tx) => {
      await tx.commit(committedState(rows), pendingDelivery(rows, pending));
      return 'committed';
    }),
  ).toBe('committed');
}

function attemptPending(store: PostgresAccountStore, pending: readonly PendingEntry[], rows = [first, second, third]) {
  return store.withAccount(accountKey, window, (tx) => rejectionOf(tx.commit(committedState(rows), pendingDelivery(rows, pending))));
}

describe.skipIf(!databaseAvailable)('PostgresAccountStore pending entries', () => {
  test('two complete commits keep only the pending rows of the second, in delivered order and tagged with its run', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitPending(store, [reserved, undated]);
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1), pendingRow(undated, 2, 1)]);
        await commitPending(store, [undated, blank, reserved]);
        expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 2), pendingRow(blank, 2, 2), pendingRow(reserved, 3, 2)]);
        await withClient(database, async (sql) => {
          expect(await sql`select result from sync_runs order by id`).toEqual([{ result: 'complete' }, { result: 'complete' }]);
        });
      });
    });
  });

  test('an empty pending list deletes the stored pending rows', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitPending(store, [reserved, undated]);
        await commitPending(store, []);
        expect(await storedPending(db)).toEqual([]);
        await withClient(database, async (sql) =>
          expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 2, states: 1, runs: 2, open: 0 }),
        );
      });
    });
  });

  test('a delivery without pending entries, a run without a commit and a state-only commit leave the pending rows', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitPending(store, [reserved, undated]);
        const kept = [pendingRow(reserved, 1, 1), pendingRow(undated, 2, 1)];
        const fourth = booking({ bookingDate: '2026-01-21', amountMinor: 7n, occurrence: 1 });
        const rows = [first, second, third, fourth];
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState(rows), { bookings: [fourth], added: 1 });
            return 'imported';
          }),
        ).toBe('imported');
        expect(await storedPending(db)).toEqual(kept);
        expect(await store.withAccount(accountKey, window, async () => 'read only')).toBe('read only');
        expect(await storedPending(db)).toEqual(kept);
        expect(await halt(store, accountKey)).toBe('halted');
        expect(await storedPending(db)).toEqual(kept);
        await withClient(database, async (sql) => {
          expect(await sql`select result from sync_runs order by id`).toEqual([
            { result: 'complete' },
            { result: 'complete' },
            { result: 'noChange' },
          ]);
        });
      });
    });
  });

  test('a rejected commit leaves the pending rows, the bookings and the checkpoint', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitPending(store, [reserved], [first, second]);
        const clash = { ...booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }), matchKey: first.matchKey };
        expect(await attemptPending(store, [undated, blank], [first, second, third, clash])).toEqual({
          reason: 'stateWriteFailed',
          message: '',
        });
        await withClient(database, async (sql) => {
          await sql`create function refuse_pending() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
          await sql`create trigger refuse_pending before insert on pending_bookings for each row execute function refuse_pending()`;
        });
        expect(await attemptPending(store, [undated], [first, second, third])).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1)]);
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first, second]));
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 4, open: 0 });
          expect(await sql`select result from sync_runs order by id`).toEqual([
            { result: 'complete' },
            { result: 'rejected' },
            { result: 'rejected' },
            { result: 'noChange' },
          ]);
        });
      });
    });
  });

  test('a commit on a lost connection leaves the pending rows', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store, db) => {
        await commitPending(store, [reserved]);
        let rejection: unknown;
        await store.withAccount(accountKey, window, async (tx) => {
          await withClient(
            database,
            (sql) => sql`select pg_terminate_backend(pid, 5000) from pg_locks
              where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`,
          );
          rejection = await rejectionOf(
            tx.commit(committedState([first, second, third]), pendingDelivery([first, second, third], [undated])),
          );
          return 'returned';
        });
        expect(rejection).toMatchObject({ reason: 'stateWriteFailed', message: '' });
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1)]);
      });
    });
  });

  test('pending rows the database does not read back as delivered reject the commit', async () => {
    const tampering: [string, string][] = [
      ['amount', 'new.amount_minor := new.amount_minor + 1'],
      ['currency', "new.currency := 'USD'"],
      ['booking date', 'new.booking_date := new.booking_date + 1'],
      ['value date', 'new.value_date := new.value_date - 1'],
      ['description', "new.description := new.description || ' changed'"],
      ['bank reference', 'new.bank_reference := upper(new.bank_reference)'],
      ['missing booking date read as present', 'new.booking_date := coalesce(new.booking_date, new.value_date)'],
      ['missing value date read as present', 'new.value_date := coalesce(new.value_date, new.booking_date)'],
      ['missing description read as empty', "new.description := coalesce(new.description, '')"],
      ['missing bank reference read as empty', "new.bank_reference := coalesce(new.bank_reference, '')"],
      ['empty description read as missing', "new.description := nullif(new.description, '')"],
      ['reversed order', 'new.position := 4 - new.position'],
      ['gapped positions', 'new.position := new.position * 2'],
      ['dropped row', 'return null'],
      [
        'extra row',
        `if new.position = 1 then insert into pending_bookings (account_id, sync_run_id, position, value_date, amount_minor, currency)
          values (new.account_id, new.sync_run_id, 99, date '2026-02-02', 1, 'EUR'); end if`,
      ],
    ];
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitPending(store, [undated]);
        for (const [, statement] of tampering) {
          await withClient(database, async (sql) => {
            await sql.unsafe(
              `create function tamper_pending() returns trigger language plpgsql as $$ begin ${statement}; return new; end $$`,
            );
            await sql`create trigger tamper_pending before insert on pending_bookings for each row execute function tamper_pending()`;
          });
          const rejection = await attemptPending(store, [reserved, undated, blank]);
          await withClient(database, async (sql) => {
            await sql`drop trigger tamper_pending on pending_bookings`;
            await sql`drop function tamper_pending`;
          });
          expect(rejection).toEqual({ reason: 'stateWriteFailed', message: '' });
          expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 1)]);
        }
        await withClient(database, async (sql) => expect(await counts(sql)).toMatchObject({ bookings: 3, snapshots: 1, open: 0 }));
        await commitPending(store, [reserved, undated, blank]);
        const runs = tampering.length + 2;
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, runs), pendingRow(undated, 2, runs), pendingRow(blank, 3, runs)]);
      });
    });
  });

  test('invalid delivered pending entries are rejected before anything is written', async () => {
    const cases: [string, unknown][] = [
      ['another currency', [{ ...reserved, currency: 'USD' }]],
      ['currency EURO', [{ ...reserved, currency: 'EURO' }]],
      ['lower-case currency', [{ ...reserved, currency: 'eur' }]],
      ['no date', [{ amountMinor: 1n, currency: 'EUR' }]],
      ['bad booking date', [{ ...reserved, bookingDate: '2026-02-30' }]],
      ['bad value date', [{ ...undated, valueDate: '20260202' }]],
      ['null booking date', [{ ...undated, bookingDate: null }]],
      ['number amount', [{ ...reserved, amountMinor: -1999 }]],
      ['number description', [{ ...reserved, description: 7 }]],
      ['null bank reference', [{ ...reserved, bankReference: null }]],
      ['null entry', [null]],
      ['a valid entry after an invalid one', [{ ...reserved, currency: 'USD' }, undated]],
      ['a list object', { 0: reserved, length: 1 }],
      ['null list', null],
    ];
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitPending(store, [reserved]);
        for (const [, pending] of cases) {
          expect(await attemptPending(store, pending as readonly PendingEntry[])).toEqual({ reason: 'stateWriteFailed', message: '' });
          expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1)]);
          await withClient(database, async (sql) => {
            expect(await counts(sql)).toMatchObject({ bookings: 3, snapshots: 1, open: 0 });
            expect(await sql`select result from sync_runs order by id desc limit 1`).toEqual([{ result: 'rejected' }]);
          });
        }
      });
    });
  });

  test('extra fields on a pending entry are dropped', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        const extra = { ...reserved, entryStatus: 'pending', note: 'fixture extra field' } as PendingEntry;
        await commitPending(store, [extra, undated]);
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1), pendingRow(undated, 2, 1)]);
      });
    });
  });

  test('a commit whose state does not read back leaves the pending rows', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitPending(store, [reserved]);
        const rows = [first, second, third];
        const outcome = await store.withAccount(accountKey, window, (tx) =>
          rejectionOf(tx.commit(committedState([first, second]), pendingDelivery(rows, [undated, blank]))),
        );
        expect(outcome).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1)]);
        await withClient(database, async (sql) => {
          expect(await sql`select result from sync_runs order by id`).toEqual([{ result: 'complete' }, { result: 'rejected' }]);
        });
      });
    });
  });

  test('pending amounts round-trip exactly and never land in bookings or balance snapshots', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        const huge = { ...undated, amountMinor: big };
        const negative = { ...reserved, amountMinor: -big };
        const rows = [first, second];
        const state = committedState(rows);
        const small = { ...balance, amountMinor: 123n };
        const next = state.committed && {
          ...state,
          committed: { ...state.committed, balance: { ...balanceEvidence, amountMinor: '123' } },
        };
        if (!next) throw new Error('no committed state');
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(next, { bookings: rows, balance: small, added: 2, pending: [huge, negative, reserved, undated] });
            return 'committed';
          }),
        ).toBe('committed');
        const stored = await storedPending(db);
        expect(stored.map((row) => row.amountMinor)).toEqual([big, -big, -1999n, -424_242n]);
        expect(stored[0]?.amountMinor).toBe(big);
        expect(stored[1]?.amountMinor).toBe(-big);
        await withClient(database, async (sql) => {
          expect(await sql`select amount_minor::text as amount from pending_bookings order by position`).toEqual([
            { amount: '9007199254740993' },
            { amount: '-9007199254740993' },
            { amount: '-1999' },
            { amount: '-424242' },
          ]);
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 1, open: 0 });
          expect(
            await sql`select (select count(*)::int from bookings where amount_minor not in (-155)) as bookings,
              (select count(*)::int from balance_snapshots where amount_minor <> 123) as snapshots`,
          ).toEqual([{ bookings: 0, snapshots: 0 }]);
        });
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(next);
      });
    });
  });
});

describe.skipIf(!databaseAvailable)('PostgresAccountStore pending entries per account', () => {
  test('replacing the pending rows of one account leaves those of another account of the login', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store, db) => {
        await commitPending(store, [reserved], [first]);
        await commitPending(store, [undated, blank], [secondFirst], secondKey);
        await commitPending(store, [], [first]);
        const [other] = await db.select({ id: pendingBookings.accountId }).from(pendingBookings).limit(1);
        expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 2), pendingRow(blank, 2, 2)]);
        await withClient(database, async (sql) => {
          expect(await sql`select account_key from accounts where id = ${other?.id}`).toEqual([{ account_key: secondKey }]);
        });
      });
    });
  });
});

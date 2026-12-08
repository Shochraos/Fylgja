import { describe, expect, test } from 'bun:test';
import { asc } from 'drizzle-orm';
import type { Delivery, StoredBooking } from '../../src/banking/account-store';
import type { ClosingBalance } from '../../src/banking/fints/types';
import type { Database } from '../../src/storage/database';
import type { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { closingBalances } from '../../src/storage/schema';
import {
  accountKey,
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

const closing: ClosingBalance = { day: window.to, amountMinor: -big, currency: 'EUR' };
const later: ClosingBalance = { day: window.to, amountMinor: big, currency: 'EUR' };

function closingDelivery(rows: readonly StoredBooking[], closingBalance: ClosingBalance): Delivery {
  return { ...delivery(rows), pending: [], closingBalance };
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

function closingRow(balance: ClosingBalance, syncRunId: number) {
  return { syncRunId, day: balance.day, amountMinor: balance.amountMinor, currency: balance.currency };
}

async function commitClosing(store: PostgresAccountStore, balance: ClosingBalance, rows = [first, second, third], key = accountKey) {
  expect(
    await store.withAccount(key, window, async (tx) => {
      await tx.commit(committedState(rows), closingDelivery(rows, balance));
      return 'committed';
    }),
  ).toBe('committed');
}

function attemptClosing(store: PostgresAccountStore, balance: unknown) {
  const rows = [first, second, third];
  return store.withAccount(accountKey, window, (tx) =>
    rejectionOf(tx.commit(committedState(rows), closingDelivery(rows, balance as ClosingBalance))),
  );
}

describe.skipIf(!databaseAvailable)('PostgresAccountStore closing balances', () => {
  test('each complete commit adds one closing balance row tagged with its run, amounts exact', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitClosing(store, closing);
        await commitClosing(store, later);
        expect(await storedClosings(db)).toEqual([closingRow(closing, 1), closingRow(later, 2)]);
        await withClient(database, async (sql) => {
          expect(await sql`select amount_minor::text as amount, day::text as day from closing_balances order by id`).toEqual([
            { amount: '-9007199254740993', day: '2026-01-31' },
            { amount: '9007199254740993', day: '2026-01-31' },
          ]);
        });
      });
    });
  });

  test('a delivery without a closing balance, a run without a commit and a state-only commit add no row', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitClosing(store, closing);
        const rows = [first, second, third];
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState(rows), { bookings: [], added: 0 });
            return 'imported';
          }),
        ).toBe('imported');
        expect(await store.withAccount(accountKey, window, async () => 'read only')).toBe('read only');
        expect(
          await store.withAccount(accountKey, null, async (tx) => {
            await tx.commit({ ...tx.state, authHalted: true });
            return 'halted';
          }),
        ).toBe('halted');
        expect(await storedClosings(db)).toEqual([closingRow(closing, 1)]);
      });
    });
  });

  test('invalid delivered closing balances are rejected before anything is written', async () => {
    const cases: [string, unknown][] = [
      ['another currency than the account', { ...closing, currency: 'USD' }],
      ['lower-case currency', { ...closing, currency: 'eur' }],
      ['currency EURO', { ...closing, currency: 'EURO' }],
      ['invalid day', { ...closing, day: '2026-02-30' }],
      ['compact day', { ...closing, day: '20260131' }],
      ['number amount', { ...closing, amountMinor: -1 }],
      ['string amount', { ...closing, amountMinor: '-1' }],
      ['null', null],
      ['a list', [closing.day, closing.amountMinor, closing.currency]],
    ];
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitClosing(store, closing);
        for (const [, balance] of cases) {
          expect(await attemptClosing(store, balance)).toEqual({ reason: 'stateWriteFailed', message: '' });
          expect(await storedClosings(db)).toEqual([closingRow(closing, 1)]);
          await withClient(database, async (sql) => {
            expect(await counts(sql)).toMatchObject({ bookings: 3, snapshots: 1, open: 0 });
            expect(await sql`select result from sync_runs order by id desc limit 1`).toEqual([{ result: 'rejected' }]);
          });
        }
      });
    });
  });

  test('a closing row the database does not read back as delivered rejects the commit', async () => {
    const tampering: [string, string][] = [
      ['amount', 'new.amount_minor := new.amount_minor + 1'],
      ['currency', "new.currency := 'USD'"],
      ['day', 'new.day := new.day - 1'],
      ['dropped row', 'return null'],
    ];
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitClosing(store, closing);
        for (const [, statement] of tampering) {
          await withClient(database, async (sql) => {
            await sql.unsafe(
              `create function tamper_closing() returns trigger language plpgsql as $$ begin ${statement}; return new; end $$`,
            );
            await sql`create trigger tamper_closing before insert on closing_balances for each row execute function tamper_closing()`;
          });
          const rejection = await attemptClosing(store, later);
          await withClient(database, async (sql) => {
            await sql`drop trigger tamper_closing on closing_balances`;
            await sql`drop function tamper_closing`;
          });
          expect(rejection).toEqual({ reason: 'stateWriteFailed', message: '' });
          expect(await storedClosings(db)).toEqual([closingRow(closing, 1)]);
        }
        await commitClosing(store, later);
        expect(await storedClosings(db)).toEqual([closingRow(closing, 1), closingRow(later, tampering.length + 2)]);
      });
    });
  });

  test('a refused closing insert rolls back the whole commit and keeps the checkpoint', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitClosing(store, closing, [first, second]);
        await withClient(database, async (sql) => {
          await sql`create function refuse_closing() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
          await sql`create trigger refuse_closing before insert on closing_balances for each row execute function refuse_closing()`;
        });
        const rows = [first, second, third];
        const rejection = await store.withAccount(accountKey, window, (tx) =>
          rejectionOf(
            tx.commit(committedState(rows), {
              ...closingDelivery(rows, later),
              pending: [{ bookingDate: '2026-01-30', amountMinor: -1n, currency: 'EUR' }],
            }),
          ),
        );
        expect(rejection).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await storedClosings(db)).toEqual([closingRow(closing, 1)]);
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first, second]));
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 3, open: 0 });
          expect(await sql`select count(*)::int as n from pending_bookings`).toEqual([{ n: 0 }]);
        });
      });
    });
  });

  test('closing rows belong to the account that was read', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store) => {
        await commitClosing(store, closing, [first]);
        await commitClosing(store, later, [secondFirst], secondKey);
        await withClient(database, async (sql) => {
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

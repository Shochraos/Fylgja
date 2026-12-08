import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { type MonthSpendingRow, PostgresSpendingReads } from '../../src/storage/postgres-spending-reads';
import { withServer } from '../fixtures/api-server';
import { grantViewer, type Reader, seedAccount, seedBookings, seedReader, seedRun } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

interface PendingEntry {
  readonly position: number;
  readonly bookingDate: string | null;
  readonly valueDate: string | null;
  readonly amountMinor: bigint;
}

interface Seeded {
  readonly reads: PostgresSpendingReads;
  readonly alice: Reader;
  readonly second: string;
  readonly foreign: readonly string[];
  readonly food: string;
  readonly transfer: string;
}

const range = { from: '2026-11-01', to: '2026-12-31' };

async function created(categories: PostgresCategories, userId: string, name: string): Promise<string> {
  const result = await categories.create(userId, { name, colour: 1 });
  if (typeof result === 'string') throw new Error(result);
  return result.id;
}

function present(id: string | undefined): string {
  if (id === undefined) throw new Error('no booking');
  return id;
}

async function assign(categories: PostgresCategories, userId: string, ids: readonly (string | undefined)[], categoryId: string) {
  expect(await categories.assign(userId, ids.map(present), categoryId)).toBe('done');
}

async function seedPending(sql: SQL, accountId: string, entries: readonly PendingEntry[]): Promise<void> {
  const runId = await seedRun(sql, accountId);
  for (const { position, bookingDate, valueDate, amountMinor } of entries)
    await sql`
      insert into pending_bookings (account_id, sync_run_id, position, booking_date, value_date, amount_minor, currency, description)
      values (${accountId}, ${runId}, ${position}, ${bookingDate}, ${valueDate}, ${amountMinor.toString()}, 'EUR', 'pending')`;
}

async function seedForeign(sql: SQL, alice: Reader, bob: Reader): Promise<string[]> {
  await seedBookings(sql, bob.held.accountId, [{ bookingDate: '2026-11-05', amountMinor: -6000n }]);
  await seedPending(sql, bob.held.accountId, [{ position: 2, bookingDate: '2026-11-05', valueDate: null, amountMinor: -60n }]);
  const viewed = await seedAccount(sql, bob, 'bob-viewed');
  await grantViewer(sql, alice.userId, { accountId: viewed });
  await seedBookings(sql, viewed, [{ bookingDate: '2026-11-06', amountMinor: -7000n }]);
  return [bob.held.accountId, viewed];
}

function withSpending(run: (seeded: Seeded) => Promise<void>): Promise<void> {
  return withServer(async ({ app, sql }) => {
    const alice = await seedReader(app, sql, 'alice');
    const bob = await seedReader(app, sql, 'bob');
    const categories = new PostgresCategories(app.db);
    const first = await seedBookings(sql, alice.held.accountId, [
      { bookingDate: '2026-11-03', amountMinor: -5000n },
      { bookingDate: '2026-11-10', amountMinor: 1200n },
      { bookingDate: '2026-11-15', amountMinor: -3000n },
      { bookingDate: '2026-11-20', amountMinor: -700n },
      { bookingDate: '2026-12-02', amountMinor: -400n },
      { bookingDate: '2026-12-05', amountMinor: 2500n },
      { bookingDate: '2026-10-31', amountMinor: -999n },
      { bookingDate: '2027-01-01', amountMinor: -888n },
    ]);
    await sql`update bookings set currency = 'USD' where id = ${first[3] ?? ''}`;
    const second = await seedAccount(sql, alice, 'alice-second');
    const others = await seedBookings(sql, second, [
      { bookingDate: '2026-12-09', amountMinor: -2000n },
      { bookingDate: '2026-11-11', amountMinor: -100n },
    ]);
    const food = await created(categories, alice.userId, 'Food');
    const [stored] = await categories.list(alice.userId);
    if (stored === undefined) throw new Error('no Transfer');
    await assign(categories, alice.userId, [first[0], first[1], others[0]], food);
    await assign(categories, alice.userId, [first[2]], stored.id);
    await sql`insert into account_access (account_id, user_id, role) values (${alice.held.accountId}, ${bob.userId}, 'owner')`;
    await assign(categories, bob.userId, [first[0], first[4]], await created(categories, bob.userId, 'Groceries'));
    await seedPending(sql, second, [{ position: 1, bookingDate: '2026-11-25', valueDate: null, amountMinor: -300n }]);
    await seedPending(sql, alice.held.accountId, [
      { position: 2, bookingDate: null, valueDate: '2026-12-20', amountMinor: -150n },
      { position: 3, bookingDate: '2026-12-21', valueDate: '2027-01-03', amountMinor: 50n },
      { position: 4, bookingDate: '2027-01-02', valueDate: '2026-12-30', amountMinor: -77n },
      { position: 5, bookingDate: null, valueDate: '2026-10-31', amountMinor: -66n },
    ]);
    const foreign = await seedForeign(sql, alice, bob);
    await run({ reads: new PostgresSpendingReads(app.db), alice, second, foreign, food, transfer: stored.id });
  });
}

function row(month: string, categoryId: string | null, netMinor: bigint, outgoingMinor: bigint, extra: Partial<MonthSpendingRow> = {}) {
  return { month, currency: 'EUR', categoryId, builtIn: null, pending: false, netMinor, outgoingMinor, ...extra };
}

function sorted(rows: readonly MonthSpendingRow[] | 'notFound'): readonly MonthSpendingRow[] {
  if (rows === 'notFound') throw new Error('notFound');
  const key = (entry: MonthSpendingRow) => JSON.stringify([entry.month, entry.currency, entry.pending, entry.categoryId ?? '']);
  return [...rows].sort((left, right) => (key(left) < key(right) ? -1 : 1));
}

function bookedRows({ food, transfer }: Seeded): MonthSpendingRow[] {
  return [
    row('2026-11', food, -3800n, -5000n),
    row('2026-11', transfer, -3000n, -3000n, { builtIn: 'transfer' }),
    row('2026-11', null, -100n, -100n),
    row('2026-11', null, -700n, -700n, { currency: 'USD' }),
    row('2026-12', food, -2000n, -2000n),
    row('2026-12', null, 2100n, -400n),
  ];
}

describe.skipIf(!databaseAvailable)('PostgresSpendingReads', () => {
  test('booked rows of owned accounts per month, currency and own category, inclusive days', async () => {
    await withSpending(async (seeded) => {
      const rows = await seeded.reads.monthlyRows(seeded.alice.userId, { ...range, accounts: undefined, pending: false });
      expect(sorted(rows)).toEqual(sorted(bookedRows(seeded)));
    });
  });

  test('pending entries in range by booking date, else value date, add uncategorized pending rows', async () => {
    await withSpending(async (seeded) => {
      const rows = await seeded.reads.monthlyRows(seeded.alice.userId, { ...range, accounts: undefined, pending: true });
      expect(sorted(rows)).toEqual(
        sorted([
          ...bookedRows(seeded),
          row('2026-11', null, -300n, -300n, { pending: true }),
          row('2026-12', null, -100n, -150n, { pending: true }),
        ]),
      );
    });
  });

  test('an accounts filter of one owned ID reads only that account', async () => {
    await withSpending(async ({ reads, alice, second, food }) => {
      const rows = await reads.monthlyRows(alice.userId, { ...range, accounts: [second], pending: true });
      expect(sorted(rows)).toEqual(
        sorted([
          row('2026-11', null, -100n, -100n),
          row('2026-11', null, -300n, -300n, { pending: true }),
          row('2026-12', food, -2000n, -2000n),
        ]),
      );
    });
  });

  test('an account the user does not own is notFound, alone or beside an owned one', async () => {
    await withSpending(async ({ reads, alice, second, foreign }) => {
      for (const id of [...foreign, 'not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
        expect(await reads.monthlyRows(alice.userId, { ...range, accounts: [id], pending: false })).toBe('notFound');
        expect(await reads.monthlyRows(alice.userId, { ...range, accounts: [second, id], pending: true })).toBe('notFound');
      }
    });
  });

  test('sums above 2^53 stay exact', async () => {
    await withServer(async ({ app, sql }) => {
      const carol = await seedReader(app, sql, 'carol');
      const categories = new PostgresCategories(app.db);
      const ids = await seedBookings(sql, carol.held.accountId, [
        { bookingDate: '2026-11-03', amountMinor: -(2n ** 53n) },
        { bookingDate: '2026-11-04', amountMinor: -1n },
      ]);
      const big = await created(categories, carol.userId, 'Big');
      await assign(categories, carol.userId, ids, big);
      const rows = await new PostgresSpendingReads(app.db).monthlyRows(carol.userId, { ...range, accounts: undefined, pending: false });
      expect(rows).toEqual([row('2026-11', big, -(2n ** 53n) - 1n, -(2n ** 53n) - 1n)]);
    });
  });

  test('a range without bookings gives no rows', async () => {
    await withSpending(async ({ reads, alice }) => {
      expect(await reads.monthlyRows(alice.userId, { from: '2025-03-01', to: '2025-03-31', accounts: undefined, pending: true })).toEqual(
        [],
      );
    });
  });
});

import { expect, test } from 'bun:test';
import { type MonthlyQuery, SpendingReads } from '../../src/read-api/spending-reads';
import type { MonthSpendingRow, SpendingQuery } from '../../src/storage/postgres-spending-reads';

function row(month: string, categoryId: string | null, netMinor: bigint, outgoingMinor = netMinor): MonthSpendingRow {
  return { month, currency: 'EUR', categoryId, builtIn: null, pending: false, netMinor, outgoingMinor };
}

function stub(answer: readonly MonthSpendingRow[] | 'notFound') {
  const queries: { userId: string; query: SpendingQuery }[] = [];
  const store = {
    monthlyRows: async (userId: string, query: SpendingQuery) => {
      queries.push({ userId, query });
      return answer;
    },
  };
  return { reads: new SpendingReads(store), queries };
}

const rows = [row('2026-11', 'food', -1000n), row('2027-01', 'food', -500n), row('2027-01', null, 300n, -200n)];

test('period merges the rows of all months and passes the query through', async () => {
  const { reads, queries } = stub(rows);
  const query = { from: '2026-11-15', to: '2027-01-20', accounts: ['a'], pending: true };
  expect(await reads.period('user', query)).toEqual([
    { currency: 'EUR', categoryId: 'food', pending: false, spentMinor: 1500n },
    { currency: 'EUR', categoryId: null, pending: false, spentMinor: 200n },
  ]);
  expect(queries).toEqual([{ userId: 'user', query }]);
});

test('monthly reads whole months and lists every month, an empty one with no totals', async () => {
  const { reads, queries } = stub(rows);
  const query: MonthlyQuery = { from: '2026-11', to: '2027-01', accounts: undefined, pending: false };
  expect(await reads.monthly('user', query)).toEqual([
    { month: '2026-11', totals: [{ currency: 'EUR', categoryId: 'food', pending: false, spentMinor: 1000n }] },
    { month: '2026-12', totals: [] },
    {
      month: '2027-01',
      totals: [
        { currency: 'EUR', categoryId: 'food', pending: false, spentMinor: 500n },
        { currency: 'EUR', categoryId: null, pending: false, spentMinor: 200n },
      ],
    },
  ]);
  expect(queries).toEqual([{ userId: 'user', query: { from: '2026-11-01', to: '2027-01-31', accounts: undefined, pending: false } }]);
});

test('monthly ends on the last day of a short month', async () => {
  const { reads, queries } = stub([]);
  expect(await reads.monthly('user', { from: '2028-02', to: '2028-02', accounts: ['a'], pending: true })).toEqual([
    { month: '2028-02', totals: [] },
  ]);
  expect(queries.map(({ query }) => [query.from, query.to])).toEqual([['2028-02-01', '2028-02-29']]);
});

test('notFound from the store is passed on', async () => {
  const { reads } = stub('notFound');
  expect(await reads.period('user', { from: '2026-11-01', to: '2026-11-30', accounts: ['x'], pending: false })).toBe('notFound');
  expect(await reads.monthly('user', { from: '2026-11', to: '2026-12', accounts: ['x'], pending: false })).toBe('notFound');
});

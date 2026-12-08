import { expect, test } from 'bun:test';
import { cashSeries } from '../../src/net-worth/cash-series';
import type { AccountHistory } from '../../src/net-worth/figures';

const giro: AccountHistory = {
  closingDay: '2026-03-31',
  closingMinor: 1_000n,
  coverageFrom: '2026-03-01',
  dailySums: [{ day: '2026-03-31', amountMinor: 200n }],
};

const savings: AccountHistory = {
  closingDay: '2026-03-31',
  closingMinor: 5_000n,
  coverageFrom: '2026-03-30',
  dailySums: [],
};

test('sums the accounts per day', () => {
  expect(cashSeries([giro, savings], ['2026-03-30', '2026-03-31'])).toEqual([5_800n, 6_000n]);
});

test('a day where one of two accounts has no data is null', () => {
  expect(cashSeries([giro, savings], ['2026-03-29', '2026-04-01'])).toEqual([null, null]);
});

test('an account without a closing balance makes every day null', () => {
  expect(cashSeries([giro, null], ['2026-03-30', '2026-03-31'])).toEqual([null, null]);
});

import { expect, test } from 'bun:test';
import { overviewResponse } from '../src/http/net-worth-schemas';
import { overviewJson } from '../src/read-api/net-worth-json';
import type { Overview } from '../src/read-api/overview-groups';

const split = { cash: 5n, savings: null, investments: null, liabilities: null, other: null };

const overview: Overview = {
  banks: [{ loginId: 'gone', login: null, lastCompleteSync: null, subtotals: [{ currency: 'EUR', amountMinor: 5n }], entries: [] }],
  shared: [],
  netWorth: {
    totals: [
      { currency: 'EUR', totalMinor: 5n, split },
      { currency: 'USD', totalMinor: 7n, split: { ...split, cash: 7n } },
    ],
    missing: [],
  },
  change: { changes: [{ currency: 'EUR', amountMinor: 1n }], missing: ['dollar'] },
};

test('a group without login state shows the login ID with login null and its figures', () => {
  expect(overviewJson(overview).banks).toEqual([
    { id: 'gone', login: null, lastCompleteSync: null, subtotals: [{ amountMinor: '5', currency: 'EUR' }], items: [] },
  ]);
});

test('a bucket without items is null in the split and a currency without a change has no changeSinceMonthEnd', () => {
  const json = overviewJson(overview);
  expect(json.netWorth.totals).toEqual([
    {
      currency: 'EUR',
      total: { amountMinor: '5', currency: 'EUR' },
      changeSinceMonthEnd: { amountMinor: '1', currency: 'EUR' },
      split: { cash: { amountMinor: '5', currency: 'EUR' }, savings: null, investments: null, liabilities: null, other: null },
    },
    {
      currency: 'USD',
      total: { amountMinor: '7', currency: 'USD' },
      changeSinceMonthEnd: null,
      split: { cash: { amountMinor: '7', currency: 'USD' }, savings: null, investments: null, liabilities: null, other: null },
    },
  ]);
  expect(json.netWorth.changeMissing).toEqual(['dollar']);
  expect(overviewResponse.safeParse(json).success).toBe(true);
});

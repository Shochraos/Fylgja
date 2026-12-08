import { expect, test } from 'bun:test';
import { monthlySpendingJson, spendingJson } from '../../src/read-api/spending-json';

const total = { currency: 'EUR', categoryId: 'food', pending: false, spentMinor: 9_007_199_254_740_993n };

test('spent amounts leave as exact decimal strings', () => {
  expect(spendingJson([total, { ...total, categoryId: null, pending: true, spentMinor: -5n }])).toEqual({
    totals: [
      { currency: 'EUR', categoryId: 'food', pending: false, spentMinor: '9007199254740993' },
      { currency: 'EUR', categoryId: null, pending: true, spentMinor: '-5' },
    ],
  });
});

test('months keep their order and an empty month keeps an empty list', () => {
  expect(
    monthlySpendingJson([
      { month: '2026-11', totals: [] },
      { month: '2026-12', totals: [total] },
    ]),
  ).toEqual({
    months: [
      { month: '2026-11', totals: [] },
      { month: '2026-12', totals: [{ currency: 'EUR', categoryId: 'food', pending: false, spentMinor: '9007199254740993' }] },
    ],
  });
});

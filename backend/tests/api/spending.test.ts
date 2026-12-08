import { expect, test } from 'bun:test';
import { type SpendingRow, spendingTotals } from '../../src/categories/spending';

function row(overrides: Partial<SpendingRow>): SpendingRow {
  return {
    currency: 'EUR',
    categoryId: 'food',
    builtIn: null,
    pending: false,
    netMinor: 0n,
    outgoingMinor: 0n,
    ...overrides,
  };
}

test('a category spends its net total, so a refund reduces it', () => {
  expect(spendingTotals([row({ netMinor: -5000n, outgoingMinor: -5000n }), row({ netMinor: 1200n, outgoingMinor: 0n })])).toEqual([
    { currency: 'EUR', categoryId: 'food', pending: false, spentMinor: 3800n },
  ]);
});

test('a category with only income spends a negative total', () => {
  expect(spendingTotals([row({ netMinor: 2000n, outgoingMinor: 0n })])).toEqual([
    { currency: 'EUR', categoryId: 'food', pending: false, spentMinor: -2000n },
  ]);
});

test('uncategorized spends only its outgoing total', () => {
  expect(spendingTotals([row({ categoryId: null, netMinor: -3000n, outgoingMinor: -4000n })])).toEqual([
    { currency: 'EUR', categoryId: null, pending: false, spentMinor: 4000n },
  ]);
});

test('uncategorized income alone gives no total', () => {
  expect(spendingTotals([row({ categoryId: null, netMinor: 2500n, outgoingMinor: 0n })])).toEqual([]);
});

test('transfer rows are left out', () => {
  expect(
    spendingTotals([
      row({ categoryId: 'transfer-id', builtIn: 'transfer', netMinor: -9000n, outgoingMinor: -9000n }),
      row({ netMinor: -100n, outgoingMinor: -100n }),
    ]),
  ).toEqual([{ currency: 'EUR', categoryId: 'food', pending: false, spentMinor: 100n }]);
});

test('rows of one category, currency and pending flag are merged', () => {
  expect(
    spendingTotals([
      row({ netMinor: -1000n, outgoingMinor: -1000n }),
      row({ netMinor: -250n, outgoingMinor: -300n }),
      row({ categoryId: null, netMinor: -10n, outgoingMinor: -40n }),
      row({ categoryId: null, netMinor: 5n, outgoingMinor: -2n }),
    ]),
  ).toEqual([
    { currency: 'EUR', categoryId: 'food', pending: false, spentMinor: 1250n },
    { currency: 'EUR', categoryId: null, pending: false, spentMinor: 42n },
  ]);
});

test('currencies are kept apart and never converted', () => {
  expect(
    spendingTotals([
      row({ currency: 'USD', netMinor: -700n, outgoingMinor: -700n }),
      row({ currency: 'EUR', netMinor: -500n, outgoingMinor: -500n }),
    ]),
  ).toEqual([
    { currency: 'EUR', categoryId: 'food', pending: false, spentMinor: 500n },
    { currency: 'USD', categoryId: 'food', pending: false, spentMinor: 700n },
  ]);
});

test('zero totals are dropped, also after merging', () => {
  expect(
    spendingTotals([
      row({ netMinor: 0n, outgoingMinor: 0n }),
      row({ categoryId: 'rent', netMinor: -800n, outgoingMinor: -800n }),
      row({ categoryId: 'rent', netMinor: 800n, outgoingMinor: 0n }),
    ]),
  ).toEqual([]);
});

test('a pending uncategorized row stays apart with pending true', () => {
  expect(
    spendingTotals([
      row({ categoryId: null, pending: true, netMinor: -600n, outgoingMinor: -600n }),
      row({ categoryId: null, netMinor: -400n, outgoingMinor: -400n }),
    ]),
  ).toEqual([
    { currency: 'EUR', categoryId: null, pending: false, spentMinor: 400n },
    { currency: 'EUR', categoryId: null, pending: true, spentMinor: 600n },
  ]);
});

test('totals are sorted by currency, then booked first, then category with uncategorized last', () => {
  expect(
    spendingTotals([
      row({ currency: 'USD', categoryId: 'a', netMinor: -1n }),
      row({ categoryId: null, pending: true, outgoingMinor: -2n }),
      row({ categoryId: null, outgoingMinor: -3n }),
      row({ categoryId: 'b', netMinor: -4n }),
      row({ categoryId: 'a', netMinor: -5n }),
    ]).map((total) => [total.currency, total.pending, total.categoryId]),
  ).toEqual([
    ['EUR', false, 'a'],
    ['EUR', false, 'b'],
    ['EUR', false, null],
    ['EUR', true, null],
    ['USD', false, 'a'],
  ]);
});

test('no rows give no totals', () => {
  expect(spendingTotals([])).toEqual([]);
});

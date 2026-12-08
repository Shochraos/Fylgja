import { expect, test } from 'bun:test';
import type { ItemFigure, NetWorthOptions } from '../../src/net-worth/figures';
import { bucketOf, isCounted, netWorth, netWorthChange } from '../../src/net-worth/net-worth-total';

const all: NetWorthOptions = { investments: true, liabilities: true };

const item = (id: string, bucket: ItemFigure['bucket'], amountMinor: bigint | null, overrides: Partial<ItemFigure> = {}): ItemFigure => ({
  id,
  bucket,
  owned: true,
  currency: 'EUR',
  amountMinor,
  ...overrides,
});

const items: ItemFigure[] = [
  item('a-checking', 'cash', 120_000n),
  item('b-savings', 'savings', 500_000n),
  item('c-depot', 'investments', 300_000n),
  item('d-card', 'liabilities', -45_000n),
  item('e-unknown', 'other', 1_000n),
];

test('account kinds and depots map to their buckets', () => {
  expect(bucketOf({ kind: 'account', accountKind: 'checking' })).toBe('cash');
  expect(bucketOf({ kind: 'account', accountKind: 'savings' })).toBe('savings');
  expect(bucketOf({ kind: 'account', accountKind: 'creditCard' })).toBe('liabilities');
  expect(bucketOf({ kind: 'account', accountKind: null })).toBe('other');
  expect(bucketOf({ kind: 'depot' })).toBe('investments');
});

test('manual account kinds map to their buckets', () => {
  expect(bucketOf({ kind: 'manual', accountKind: 'checking' })).toBe('cash');
  expect(bucketOf({ kind: 'manual', accountKind: 'cash' })).toBe('cash');
  expect(bucketOf({ kind: 'manual', accountKind: 'savings' })).toBe('savings');
  expect(bucketOf({ kind: 'manual', accountKind: 'securities' })).toBe('investments');
  expect(bucketOf({ kind: 'manual', accountKind: 'creditCard' })).toBe('liabilities');
});

test('subtotals add up to the total', () => {
  const result = netWorth(items, all);
  expect(result.missing).toEqual([]);
  expect(result.totals).toEqual([
    {
      currency: 'EUR',
      totalMinor: 876_000n,
      split: { cash: 120_000n, savings: 500_000n, investments: 300_000n, liabilities: -45_000n, other: 1_000n },
    },
  ]);
});

test('a bucket without counted data has a null subtotal', () => {
  const result = netWorth([item('a-checking', 'cash', 10n)], all);
  expect(result.totals[0]?.split).toEqual({ cash: 10n, savings: null, investments: null, liabilities: null, other: null });
  expect(result.totals[0]?.totalMinor).toBe(10n);
});

test('a viewer item never counts', () => {
  const shared = item('f-shared', 'cash', 1_000_000n, { owned: false });
  expect(isCounted(shared, all)).toBe(false);
  expect(netWorth([...items, shared], all).totals[0]?.totalMinor).toBe(876_000n);
  expect(netWorth([item('g-shared', 'cash', null, { owned: false })], all)).toEqual({ totals: [], missing: [] });
});

test('leaving out investments drops depots from the total and nulls their subtotal', () => {
  const options = { investments: false, liabilities: true };
  expect(isCounted(items[2] as ItemFigure, options)).toBe(false);
  const total = netWorth(items, options).totals[0];
  expect(total?.split.investments).toBeNull();
  expect(total?.totalMinor).toBe(576_000n);
});

test('leaving out liabilities drops credit cards from the total and nulls their subtotal', () => {
  const total = netWorth(items, { investments: true, liabilities: false }).totals[0];
  expect(total?.split.liabilities).toBeNull();
  expect(total?.totalMinor).toBe(921_000n);
});

test('an owned item without data is missing and adds nothing', () => {
  const result = netWorth([...items, item('z-new', 'cash', null), item('m-depot', 'investments', null)], all);
  expect(result.missing).toEqual(['m-depot', 'z-new']);
  expect(result.totals[0]?.totalMinor).toBe(876_000n);
  expect(result.totals[0]?.split.cash).toBe(120_000n);
});

test('an excluded item without data is not missing', () => {
  expect(netWorth([item('m-depot', 'investments', null)], { investments: false, liabilities: true }).missing).toEqual([]);
});

test('two currencies give two totals sorted by currency', () => {
  const result = netWorth([item('u-usd', 'cash', 700n, { currency: 'USD' }), item('a-checking', 'cash', 100n)], all);
  expect(result.totals.map((total) => [total.currency, total.totalMinor])).toEqual([
    ['EUR', 100n],
    ['USD', 700n],
  ]);
});

test('a currency with only missing items has no total', () => {
  const result = netWorth([item('x', 'cash', null, { currency: 'USD' }), item('a', 'cash', 1n)], all);
  expect(result.totals.map((total) => [total.currency, total.totalMinor])).toEqual([['EUR', 1n]]);
  expect(result.missing).toEqual(['x']);
});

test('the change lists an item whose currency changed', () => {
  const previous = [item('a', 'cash', 5n), item('x', 'cash', 100n)];
  const current = [item('a', 'cash', 7n), item('x', 'cash', 100n, { currency: 'USD' })];
  expect(netWorthChange(current, previous, all)).toEqual({ changes: [{ currency: 'EUR', amountMinor: 2n }], missing: ['x'] });
});

test('the change sums counted items with data at both points', () => {
  const previous = [
    item('a-checking', 'cash', 100_000n),
    item('c-depot', 'investments', 290_000n),
    item('u-usd', 'cash', 5n, { currency: 'USD' }),
  ];
  const current = [
    item('a-checking', 'cash', 120_000n),
    item('c-depot', 'investments', 300_000n),
    item('u-usd', 'cash', 2n, { currency: 'USD' }),
  ];
  expect(netWorthChange(current, previous, all)).toEqual({
    changes: [
      { currency: 'EUR', amountMinor: 30_000n },
      { currency: 'USD', amountMinor: -3n },
    ],
    missing: [],
  });
});

test('the change lists an item missing at the month end', () => {
  const previous = [item('a-checking', 'cash', 100_000n), item('b-savings', 'savings', null)];
  const current = [item('a-checking', 'cash', 120_000n), item('b-savings', 'savings', 500_000n), item('n-new', 'cash', 7n)];
  expect(netWorthChange(current, previous, all)).toEqual({
    changes: [{ currency: 'EUR', amountMinor: 20_000n }],
    missing: ['b-savings', 'n-new'],
  });
});

test('the change follows the options and ignores viewer items', () => {
  const previous = [item('c-depot', 'investments', 1n), item('f-shared', 'cash', 1n, { owned: false })];
  const current = [item('c-depot', 'investments', 9n), item('f-shared', 'cash', 9n, { owned: false })];
  expect(netWorthChange(current, previous, { investments: false, liabilities: true })).toEqual({ changes: [], missing: [] });
});

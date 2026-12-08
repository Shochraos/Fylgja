import { expect, test } from 'bun:test';
import { balanceAt, coverageStart } from '../../src/net-worth/account-day-balance';
import type { AccountHistory } from '../../src/net-worth/figures';

const history: AccountHistory = {
  closingDay: '2026-03-31',
  closingMinor: 100_000n,
  coverageFrom: '2026-03-01',
  dailySums: [
    { day: '2026-03-30', amountMinor: -2_500n },
    { day: '2026-03-31', amountMinor: 1_200n },
    { day: '2026-03-15', amountMinor: 50_000n },
  ],
};

test('the balance on the closing day equals the closing balance', () => {
  expect(balanceAt(history, '2026-03-31')).toBe(100_000n);
});

test('one day earlier subtracts that later day sum', () => {
  expect(balanceAt(history, '2026-03-30')).toBe(98_800n);
  expect(balanceAt(history, '2026-03-29')).toBe(101_300n);
  expect(balanceAt(history, '2026-03-14')).toBe(51_300n);
});

test('the first covered day has a balance', () => {
  expect(balanceAt(history, '2026-03-01')).toBe(51_300n);
});

test('a day before coverage or after the closing day has no data', () => {
  expect(balanceAt(history, '2026-02-28')).toBeNull();
  expect(balanceAt(history, '2026-04-01')).toBeNull();
});

test('an account without a closing balance has no data', () => {
  expect(balanceAt(null, '2026-03-31')).toBeNull();
});

test('sums after the closing day do not change earlier balances', () => {
  const later: AccountHistory = { ...history, dailySums: [...history.dailySums, { day: '2026-04-02', amountMinor: 9_999n }] };
  expect(balanceAt(later, '2026-03-30')).toBe(98_800n);
});

test('coverage merges an overlapping and an adjacent window', () => {
  const anchor = { from: '2026-03-01', to: '2026-03-31' };
  const windows = [anchor, { from: '2026-01-20', to: '2026-02-10' }, { from: '2026-02-05', to: '2026-03-10' }];
  expect(coverageStart(anchor, windows)).toBe('2026-01-20');
});

test('coverage merges a window ending the day before the start', () => {
  const anchor = { from: '2026-03-01', to: '2026-03-31' };
  expect(coverageStart(anchor, [{ from: '2026-02-01', to: '2026-02-28' }])).toBe('2026-02-01');
});

test('coverage stops at a gap of two days', () => {
  const anchor = { from: '2026-03-01', to: '2026-03-31' };
  expect(coverageStart(anchor, [{ from: '2026-02-01', to: '2026-02-27' }])).toBe('2026-03-01');
});

test('coverage ignores a window wholly after the anchor start', () => {
  const anchor = { from: '2026-03-01', to: '2026-03-31' };
  expect(coverageStart(anchor, [{ from: '2026-03-05', to: '2026-04-30' }])).toBe('2026-03-01');
});

test('coverage does not depend on the order of the windows', () => {
  const anchor = { from: '2026-03-01', to: '2026-03-31' };
  const windows = [
    { from: '2025-12-01', to: '2026-01-05' },
    { from: '2026-01-06', to: '2026-02-01' },
    { from: '2026-02-01', to: '2026-03-01' },
  ];
  expect(coverageStart(anchor, windows)).toBe('2025-12-01');
  expect(coverageStart(anchor, [...windows].reverse())).toBe('2025-12-01');
});

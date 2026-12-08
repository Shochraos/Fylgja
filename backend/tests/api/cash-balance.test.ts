import { expect, test } from 'bun:test';
import { cashBalanceOf, cashBalanceSince } from '../../src/read-api/cash-balance';
import type { AccountFigures } from '../../src/storage/postgres-net-worth-reads';

function account(id: string, overrides: Partial<AccountFigures> = {}): AccountFigures {
  return {
    id,
    role: 'owner',
    loginId: 'login',
    sharedBy: null,
    bankCode: '50010517',
    iban: 'DE02500105170000000000',
    currency: 'EUR',
    displayName: id,
    accountKind: 'checking',
    through: null,
    current: { amountMinor: 100n, observedAt: new Date('2026-02-01T06:00:00Z') },
    lastCompleteSync: null,
    history: {
      closingDay: '2026-02-02',
      closingMinor: 100n,
      coverageFrom: '2026-01-31',
      dailySums: [{ day: '2026-02-02', amountMinor: 30n }],
    },
    ...overrides,
  };
}

function cash(...args: Parameters<typeof cashBalanceOf>) {
  const result = cashBalanceOf(...args);
  if (typeof result === 'string') throw new Error(result);
  return result;
}

test('starts loading on the day before the first day of the previous month', () => {
  expect([cashBalanceSince('2026-02'), cashBalanceSince('2026-01')]).toEqual(['2025-12-31', '2025-11-30']);
});

test('defaults to the owned checking accounts only', () => {
  const accounts = [
    account('mine'),
    account('viewed', { role: 'viewer' }),
    account('savings', { accountKind: 'savings' }),
    account('plain', { accountKind: null }),
  ];
  expect(cash(accounts, '2026-02', undefined).current).toEqual({ amountMinor: 100n, observedAt: new Date('2026-02-01T06:00:00Z') });
  expect(cash([account('viewed', { role: 'viewer' })], '2026-02', undefined).currency).toBeNull();
});

test('sums each day of the month and the previous month, null outside the coverage', () => {
  const result = cash([account('a'), account('b')], '2026-02', ['a', 'b', 'a']);
  expect(result.days.slice(0, 3)).toEqual([
    { day: '2026-02-01', amountMinor: 140n },
    { day: '2026-02-02', amountMinor: 200n },
    { day: '2026-02-03', amountMinor: null },
  ]);
  expect(result.previousDays.slice(-2)).toEqual([
    { day: '2026-01-30', amountMinor: null },
    { day: '2026-01-31', amountMinor: 140n },
  ]);
  expect(result.current).toEqual({ amountMinor: 200n, observedAt: new Date('2026-02-01T06:00:00Z') });
});

test('the current sum takes the oldest observation and is null when any chosen account has none', () => {
  const older = account('older', { current: { amountMinor: 5n, observedAt: new Date('2026-01-20T06:00:00Z') } });
  expect(cash([account('a'), older], '2026-02', ['a', 'older']).current).toEqual({
    amountMinor: 105n,
    observedAt: new Date('2026-01-20T06:00:00Z'),
  });
  expect(cash([account('a'), account('none', { current: null })], '2026-02', ['a', 'none']).current).toBeNull();
});

test('a listed ID that is not a readable account answers notFound, before the currency check', () => {
  expect(cashBalanceOf([account('a', { currency: 'USD' }), account('b')], '2026-02', ['a', 'b', 'stranger'])).toBe('notFound');
});

test('accounts in more than one currency or an invalid month answer invalidRequest', () => {
  expect(cashBalanceOf([account('a', { currency: 'USD' }), account('b')], '2026-02', ['a', 'b'])).toBe('invalidRequest');
  expect(cashBalanceOf([account('a')], '2026-13', ['a'])).toBe('invalidRequest');
});

test('no chosen account answers no currency, null days and no current balance', () => {
  const result = cash([], '2026-02', undefined);
  expect(result.currency).toBeNull();
  expect(result.current).toBeNull();
  expect([...result.days, ...result.previousDays].every((day) => day.amountMinor === null)).toBe(true);
  expect(result.previousDays).toHaveLength(31);
});

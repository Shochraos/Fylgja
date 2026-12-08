import { describe, expect, test } from 'bun:test';
import { checkTrendAccounts, sameCurrency } from '../../src/preferences/trend-accounts';

const euro = '0e5f2a3c-1b2d-4e5f-8a9b-0c1d2e3f4a5b';
const otherEuro = '1a2b3c4d-1b2d-4e5f-8a9b-0c1d2e3f4a5b';
const dollar = '7d1e9b4a-2c3d-4e5f-9a8b-1c2d3e4f5a6b';
const unreadable = '00000000-0000-4000-8000-0000000000aa';

const currencies = new Map([
  [euro, 'EUR'],
  [otherEuro, 'EUR'],
  [dollar, 'USD'],
]);

describe('sameCurrency', () => {
  test('accepts accounts that share one currency', () => {
    expect(sameCurrency([euro, otherEuro], currencies)).toBe(true);
    expect(sameCurrency([dollar], currencies)).toBe(true);
  });

  test('refuses accounts with two currencies', () => {
    expect(sameCurrency([euro, dollar], currencies)).toBe(false);
  });

  test('refuses an account without a known currency', () => {
    expect(sameCurrency([euro, unreadable], currencies)).toBe(false);
  });
});

describe('checkTrendAccounts', () => {
  test('accepts readable accounts in one currency', () => {
    expect(checkTrendAccounts([euro, otherEuro], currencies)).toEqual({ ok: true });
    expect(checkTrendAccounts([dollar], currencies)).toEqual({ ok: true });
  });

  test('accepts no accounts', () => {
    expect(checkTrendAccounts([], currencies)).toEqual({ ok: true });
  });

  test('answers notFound for an account the user cannot read', () => {
    expect(checkTrendAccounts([euro, unreadable], currencies)).toEqual({ reason: 'notFound' });
  });

  test('answers viewOptionsInvalid for readable accounts in two currencies', () => {
    expect(checkTrendAccounts([euro, dollar], currencies)).toEqual({ reason: 'viewOptionsInvalid' });
  });

  test('checks readability before the currency, so an unreadable account among mixed currencies answers notFound', () => {
    expect(checkTrendAccounts([euro, dollar, unreadable], currencies)).toEqual({ reason: 'notFound' });
    expect(checkTrendAccounts([unreadable, euro, dollar], currencies)).toEqual({ reason: 'notFound' });
  });

  test('compares the IDs exactly, so an uppercase ID is not readable', () => {
    expect(checkTrendAccounts([euro.toUpperCase()], currencies)).toEqual({ reason: 'notFound' });
  });
});

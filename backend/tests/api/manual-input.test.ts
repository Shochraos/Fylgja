import { expect, test } from 'bun:test';
import {
  isEntryDay,
  parseAccountName,
  parseAmount,
  parseBankName,
  parseCurrency,
  parseEntryDay,
  parsePaidIn,
} from '../../src/manual-accounts/manual-input';

const refusedAmounts: unknown[] = [
  '-0',
  '007',
  '+5',
  ' 5',
  '5 ',
  '1.5',
  '1e3',
  '',
  5,
  null,
  '1000000000000001',
  '-1000000000000001',
  '5\n',
  '５',
];

test('an amount is a canonical decimal integer string within the bound', () => {
  expect(parseAmount('0')).toEqual({ amountMinor: 0n });
  expect(parseAmount('12345')).toEqual({ amountMinor: 12_345n });
  expect(parseAmount('-12345')).toEqual({ amountMinor: -12_345n });
  expect(parseAmount('1000000000000000')).toEqual({ amountMinor: 1_000_000_000_000_000n });
  expect(parseAmount('-1000000000000000')).toEqual({ amountMinor: -1_000_000_000_000_000n });
});

test('an amount outside the canonical form or the bound is refused', () => {
  expect(refusedAmounts.map(parseAmount)).toEqual(refusedAmounts.map(() => ({ reason: 'amountInvalid' })));
});

test('a paid-in amount is a non-negative amount', () => {
  expect(parsePaidIn('0')).toEqual({ paidInMinor: 0n });
  expect(parsePaidIn('500')).toEqual({ paidInMinor: 500n });
  const refused = ['-1', ...refusedAmounts];
  expect(refused.map(parsePaidIn)).toEqual(refused.map(() => ({ reason: 'amountInvalid' })));
});

test('an entry day is a calendar date not after today', () => {
  expect(parseEntryDay('2026-12-07', '2026-12-07')).toEqual({ day: '2026-12-07' });
  expect(parseEntryDay('2020-02-29', '2026-12-07')).toEqual({ day: '2020-02-29' });
  expect(parseEntryDay('1900-01-01', '2026-12-07')).toEqual({ day: '1900-01-01' });
  const refused: unknown[] = ['2026-12-08', '2021-02-29', '2026-13-01', '20261207', '', 20261207, '0000-01-01', '0001-01-01', '1899-12-31'];
  expect(refused.map((value) => parseEntryDay(value, '2026-12-07'))).toEqual(refused.map(() => ({ reason: 'dayInvalid' })));
});

test('an entry day is a calendar date from 1900-01-01 on', () => {
  expect(['1900-01-01', '2020-02-29', '2999-12-31'].map(isEntryDay)).toEqual([true, true, true]);
  const refused: unknown[] = ['0000-01-01', '0001-01-01', '1899-12-31', '2021-02-29', '20261207', '', 20261207, null];
  expect(refused.map(isEntryDay)).toEqual(refused.map(() => false));
});

test('a currency is three capital letters', () => {
  expect(parseCurrency('EUR')).toEqual({ currency: 'EUR' });
  expect(parseCurrency('USD')).toEqual({ currency: 'USD' });
  const refused: unknown[] = ['eur', 'EU', 'EURO', '', 1];
  expect(refused.map(parseCurrency)).toEqual(refused.map(() => ({ reason: 'currencyInvalid' })));
});

const refusedNames: unknown[] = ['', '   ', 'a'.repeat(101), 'Trade\u0007Republic', 42];

test('a bank name is a trimmed display label', () => {
  expect(parseBankName('  Trade Republic  ')).toEqual({ name: 'Trade Republic' });
  expect(parseBankName('nameInvalid')).toEqual({ name: 'nameInvalid' });
  expect(refusedNames.map(parseBankName)).toEqual(refusedNames.map(() => ({ reason: 'nameInvalid' })));
});

test('an account name is a trimmed display label', () => {
  expect(parseAccountName('  Trade Republic  ')).toEqual({ displayName: 'Trade Republic' });
  expect(parseAccountName('displayNameInvalid')).toEqual({ displayName: 'displayNameInvalid' });
  expect(refusedNames.map(parseAccountName)).toEqual(refusedNames.map(() => ({ reason: 'displayNameInvalid' })));
});

import { expect, test } from 'bun:test';
import { ValidationError } from '../../src/banking/fints/checks';
import { checkedDepotStatement, type DepotExpectation } from '../../src/banking/fints/depot-statement';
import type { Mt535Holding, Mt535Statement } from '../../src/banking/fints/mt535-statement';
import type { FailureReason } from '../../src/banking/fints/types';

const share: Mt535Holding = {
  isin: 'IE00B5BMR087',
  wkn: 'A0YEDG',
  name: 'SYNTHETIC SHARE',
  quantity: '15.5',
  quantityKind: 'units',
  price: { kind: 'amount', value: '627.17', currency: 'EUR' },
  priceDate: '2026-01-23',
  value: { currency: 'EUR', value: '9721.14' },
  acquisitionPrice: { currency: 'USD', value: '456.114666' },
};

const bond: Mt535Holding = {
  isin: 'DE0001102580',
  quantity: '10000',
  quantityKind: 'nominal',
  price: { kind: 'percent', value: '98.5' },
  value: { currency: 'EUR', value: '9850' },
};

const unvalued: Mt535Holding = { wkn: 'A142N1', quantity: '85', quantityKind: 'units' };

const statement = (changes: Partial<Mt535Statement> = {}): Mt535Statement => ({
  safekeeping: { bankCode: '50010517', account: '9999999901' },
  statementDate: '2026-01-25',
  pages: 1,
  holdings: [share, bond, unvalued],
  total: { currency: 'EUR', value: '19571.14' },
  ...changes,
});

const expected: DepotExpectation = {
  matchesSafekeeping: (bankCode, account) => bankCode === '50010517' && account === '9999999901',
  currency: 'EUR',
  today: '2026-01-25',
};

function failure(run: () => unknown): FailureReason | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return error instanceof ValidationError ? error.reason : undefined;
  }
}

test('converts a statement whose total matches the sum of the holding values', () => {
  const depot = checkedDepotStatement(statement(), expected);
  expect(depot).toEqual({
    statementDate: '2026-01-25',
    holdings: [
      {
        isin: 'IE00B5BMR087',
        wkn: 'A0YEDG',
        name: 'SYNTHETIC SHARE',
        quantity: '15.5',
        quantityKind: 'units',
        price: { kind: 'amount', value: '627.17', currency: 'EUR' },
        priceDate: '2026-01-23',
        value: { amountMinor: 972114n, currency: 'EUR' },
        acquisitionPrice: { value: '456.114666', currency: 'USD' },
      },
      {
        isin: 'DE0001102580',
        quantity: '10000',
        quantityKind: 'nominal',
        price: { kind: 'percent', value: '98.5' },
        value: { amountMinor: 985000n, currency: 'EUR' },
      },
      { wkn: 'A142N1', quantity: '85', quantityKind: 'units' },
    ],
    total: { amountMinor: 1957114n, currency: 'EUR' },
  });
  expect(Object.isFrozen(depot)).toBe(true);
  expect(Object.isFrozen(depot.holdings)).toBe(true);
  for (const holding of depot.holdings) expect(Object.isFrozen(holding)).toBe(true);
  expect(Object.isFrozen(depot.holdings[0]?.price)).toBe(true);
  expect(Object.isFrozen(depot.holdings[0]?.value)).toBe(true);
  expect(Object.isFrozen(depot.holdings[0]?.acquisitionPrice)).toBe(true);
  expect(Object.isFrozen(depot.total)).toBe(true);
  expect(Object.keys(depot)).toEqual(['statementDate', 'holdings', 'total']);
});

test('converts a statement without total or holdings', () => {
  const { safekeeping, statementDate, pages } = statement();
  const depot = checkedDepotStatement({ safekeeping, statementDate, pages, holdings: [] }, expected);
  expect(depot).toEqual({ statementDate: '2026-01-25', holdings: [] });
  expect('total' in depot).toBe(false);
});

test('a total that differs from the sum of the holding values is depotIncomplete', () => {
  expect(failure(() => checkedDepotStatement(statement({ total: { currency: 'EUR', value: '19571.13' } }), expected))).toBe(
    'depotIncomplete',
  );
  expect(failure(() => checkedDepotStatement(statement({ holdings: [share] }), expected))).toBe('depotIncomplete');
});

test('a holding value or total in another currency is depotInvalid', () => {
  const usdShare: Mt535Holding = { ...share, value: { currency: 'USD', value: '9721.14' } };
  expect(failure(() => checkedDepotStatement(statement({ holdings: [usdShare, bond, unvalued] }), expected))).toBe('depotInvalid');
  expect(failure(() => checkedDepotStatement(statement({ total: { currency: 'USD', value: '19571.14' } }), expected))).toBe('depotInvalid');
});

test('a value or total beyond the currency minor unit is depotInvalid', () => {
  const fineShare: Mt535Holding = { ...share, value: { currency: 'EUR', value: '9721.145' } };
  expect(failure(() => checkedDepotStatement(statement({ holdings: [fineShare] }), expected))).toBe('depotInvalid');
  expect(failure(() => checkedDepotStatement(statement({ total: { currency: 'EUR', value: '19571.141' } }), expected))).toBe(
    'depotInvalid',
  );
});

test('a statement date after today is depotInvalid, today itself is accepted', () => {
  expect(failure(() => checkedDepotStatement(statement({ statementDate: '2026-01-26' }), expected))).toBe('depotInvalid');
  expect(failure(() => checkedDepotStatement(statement({ statementDate: '2026-01-24' }), expected))).toBeUndefined();
});

test('a foreign safekeeping account is statementAccountMismatch', () => {
  const foreign = statement({ safekeeping: { bankCode: '50010517', account: '9999999902' } });
  expect(failure(() => checkedDepotStatement(foreign, expected))).toBe('statementAccountMismatch');
  const otherBank = statement({ safekeeping: { bankCode: '12030000', account: '9999999901' } });
  expect(failure(() => checkedDepotStatement(otherBank, expected))).toBe('statementAccountMismatch');
});

test('passes the safekeeping bank code and account to the matcher', () => {
  const seen: string[][] = [];
  checkedDepotStatement(statement(), { ...expected, matchesSafekeeping: (bankCode, account) => seen.push([bankCode, account]) > 0 });
  expect(seen).toEqual([['50010517', '9999999901']]);
});

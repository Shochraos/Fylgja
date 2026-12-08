import { expect, test } from 'bun:test';
import { isDepotStatement } from '../../src/banking/depot-store-checks';
import { fakeDepotStatement } from '../../src/banking/fints/fake-ing-bank';
import type { DepotHolding, DepotStatement } from '../../src/banking/fints/types';

const share = fakeDepotStatement.holdings[0] as DepotHolding;
const bond = fakeDepotStatement.holdings[1] as DepotHolding;

function withHolding(change: Record<string, unknown>, remove: readonly string[] = []): unknown {
  const holding: Record<string, unknown> = { ...share, ...change };
  for (const key of remove) delete holding[key];
  return { ...fakeDepotStatement, holdings: [holding, bond] };
}

function withStatement(change: Record<string, unknown>, remove: readonly string[] = []): unknown {
  const statement: Record<string, unknown> = { ...fakeDepotStatement, ...change };
  for (const key of remove) delete statement[key];
  return statement;
}

test('accepts the fixture statement, an empty one and a holding with only the required fields', () => {
  expect(isDepotStatement(fakeDepotStatement, 'EUR')).toBe(true);
  expect(isDepotStatement({ statementDate: '2026-01-31', holdings: [] }, 'EUR')).toBe(true);
  const minimal: DepotStatement = { statementDate: '2026-01-31', holdings: [{ wkn: 'A0B1C2', quantity: '0', quantityKind: 'units' }] };
  expect(isDepotStatement(minimal, 'EUR')).toBe(true);
  expect(isDepotStatement(withHolding({}, ['wkn']), 'EUR')).toBe(true);
  expect(isDepotStatement(withHolding({}, ['isin']), 'EUR')).toBe(true);
  expect(isDepotStatement(withHolding({ quantity: '123456789012345.1234567891' }), 'EUR')).toBe(true);
});

test.each([
  ['not a record', null],
  ['an array', []],
  ['an unknown statement field', withStatement({ extra: 1 })],
  ['a missing statement date', withStatement({}, ['statementDate'])],
  ['an impossible statement date', withStatement({ statementDate: '2026-02-30' })],
  ['a statement date with a time', withStatement({ statementDate: '2026-01-31T00:00:00Z' })],
  ['holdings that are not an array', withStatement({ holdings: {} })],
  ['a holding that is not a record', withStatement({ holdings: ['holding'] })],
  ['a total in another currency', withStatement({ total: { amountMinor: 1432500n, currency: 'USD' } })],
  ['a total as a number', withStatement({ total: { amountMinor: 1432500, currency: 'EUR' } })],
  ['a total with an unknown field', withStatement({ total: { amountMinor: 1432500n, currency: 'EUR', extra: 1 } })],
  ['a total beyond bigint storage', withStatement({ total: { amountMinor: 2n ** 63n, currency: 'EUR' } })],
  ['an unknown holding field', withHolding({ extra: 'x' })],
  ['neither ISIN nor WKN', withHolding({}, ['isin', 'wkn'])],
  ['a lower-case ISIN', withHolding({ isin: 'de0005190003' })],
  ['a short ISIN', withHolding({ isin: 'DE000519000' })],
  ['an ISIN ending in a letter', withHolding({ isin: 'DE000519000X' })],
  ['a five-character WKN', withHolding({ wkn: '51900' })],
  ['a lower-case WKN', withHolding({ wkn: 'a0b1c2' })],
  ['a name with a control character', withHolding({ name: 'BMW\nAG' })],
  ['a name that is not text', withHolding({ name: 5 })],
  ['a missing quantity', withHolding({}, ['quantity'])],
  ['a quantity with a trailing zero', withHolding({ quantity: '50.0' })],
  ['a quantity with a comma', withHolding({ quantity: '50,5' })],
  ['a negative quantity', withHolding({ quantity: '-50' })],
  ['a quantity as a number', withHolding({ quantity: 50 })],
  ['an unknown quantity kind', withHolding({ quantityKind: 'pieces' })],
  ['an unknown price kind', withHolding({ price: { kind: 'yield', value: '1' } })],
  ['a price with a non-canonical value', withHolding({ price: { kind: 'amount', value: '089.5', currency: 'EUR' } })],
  ['an amount price without currency', withHolding({ price: { kind: 'amount', value: '89.5' } })],
  ['an amount price with a bad currency', withHolding({ price: { kind: 'amount', value: '89.5', currency: 'eur' } })],
  ['a percent price with a currency', withHolding({ price: { kind: 'percent', value: '98.5', currency: 'EUR' } })],
  ['an impossible price date', withHolding({ priceDate: '2026-13-01' })],
  ['a value in another currency', withHolding({ value: { amountMinor: 447500n, currency: 'USD' } })],
  ['a value as a string', withHolding({ value: { amountMinor: '447500', currency: 'EUR' } })],
  ['a value beyond bigint storage', withHolding({ value: { amountMinor: -(2n ** 63n) - 1n, currency: 'EUR' } })],
  ['an acquisition price with a trailing zero', withHolding({ acquisitionPrice: { value: '81.250', currency: 'EUR' } })],
  ['an acquisition price with a two-letter currency', withHolding({ acquisitionPrice: { value: '81.25', currency: 'EU' } })],
  ['an acquisition price with an unknown field', withHolding({ acquisitionPrice: { value: '81.25', currency: 'EUR', kind: 'x' } })],
] as const)('rejects %s', (_label, statement) => {
  expect(isDepotStatement(statement, 'EUR')).toBe(false);
});

test('checks values and totals against the given currency', () => {
  expect(isDepotStatement(fakeDepotStatement, 'USD')).toBe(false);
});

import { expect, test } from 'bun:test';
import { expectedRows, storedExactly } from '../../scripts/support/depot-check';

const rows = expectedRows();
const [holding] = rows.holdings;
const [depot] = rows.depots;

test('accepts the synthetic statement stored exactly', () => {
  expect(storedExactly(rows)).toBe(true);
  expect(holding?.isin).toBe('DE0005190003');
  expect(holding?.price_date).toBe('2026-01-30');
});

test.each([
  ['isin', { isin: 'DE0001102580' }],
  ['wkn', { wkn: null }],
  ['name', { name: 'OTHER' }],
  ['price_date', { price_date: '2026-01-29' }],
] as const)('refuses a holding with another %s', (_field, change) => {
  if (!holding) throw new Error('no holding');
  expect(storedExactly({ ...rows, holdings: [{ ...holding, ...change }, ...rows.holdings.slice(1)] })).toBe(false);
});

test.each([
  ['bank_code', { bank_code: '12030000' }],
  ['depot_number', { depot_number: '0000000046' }],
] as const)('refuses a depot row with another %s', (_field, change) => {
  if (!depot) throw new Error('no depot');
  expect(storedExactly({ ...rows, depots: [{ ...depot, ...change }] })).toBe(false);
});

test('refuses a missing or repeated depot row', () => {
  expect(storedExactly({ ...rows, depots: [] })).toBe(false);
  expect(storedExactly({ ...rows, depots: [...rows.depots, ...rows.depots] })).toBe(false);
});

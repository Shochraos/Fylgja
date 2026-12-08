import { expect, test } from 'bun:test';
import { paidIn, statementAt, statementValue, statementWindowStart } from '../../src/net-worth/depot-figures';
import type { DepotStatementFigures, HoldingFigures } from '../../src/net-worth/figures';

const holding = (overrides: Partial<HoldingFigures> = {}): HoldingFigures => ({
  quantity: '10',
  quantityKind: 'units',
  valueMinor: 15_000n,
  valueCurrency: 'EUR',
  acquisitionPrice: '12.345',
  acquisitionCurrency: 'EUR',
  ...overrides,
});

const statement = (overrides: Partial<DepotStatementFigures> = {}): DepotStatementFigures => ({
  statementDate: '2026-03-31',
  observedAt: new Date('2026-04-01T06:00:00.000Z'),
  totalMinor: null,
  totalCurrency: null,
  holdings: [holding()],
  ...overrides,
});

test('the statement total is preferred', () => {
  expect(statementValue(statement({ totalMinor: 99_000n, totalCurrency: 'EUR' }), 'EUR')).toBe(99_000n);
});

test('without a total the holding values are summed', () => {
  const figures = statement({ holdings: [holding(), holding({ valueMinor: 2_500n })] });
  expect(statementValue(figures, 'EUR')).toBe(17_500n);
});

test('a total in another currency falls back to the holding values', () => {
  expect(statementValue(statement({ totalMinor: 1n, totalCurrency: 'USD' }), 'EUR')).toBe(15_000n);
});

test('a holding without a value or in another currency leaves no value', () => {
  expect(statementValue(statement({ holdings: [holding(), holding({ valueMinor: null, valueCurrency: null })] }), 'EUR')).toBeNull();
  expect(statementValue(statement({ holdings: [holding({ valueCurrency: 'USD' })] }), 'EUR')).toBeNull();
});

test('an empty depot is worth zero', () => {
  expect(statementValue(statement({ holdings: [] }), 'EUR')).toBe(0n);
});

test('an empty depot with a total in another currency has no value', () => {
  expect(statementValue(statement({ holdings: [], totalMinor: 5n, totalCurrency: 'USD' }), 'EUR')).toBeNull();
});

test('paid-in sums quantity times acquisition price of two holdings', () => {
  const figures = statement({ holdings: [holding(), holding({ quantity: '0.5', acquisitionPrice: '0.01' })] });
  expect(paidIn(figures, 'EUR')).toBe(12_346n);
});

test('paid-in rounds the exact sum once, half away from zero', () => {
  const tiny = holding({ quantity: '1', acquisitionPrice: '0.005' });
  expect(paidIn(statement({ holdings: [tiny, tiny] }), 'EUR')).toBe(1n);
  expect(paidIn(statement({ holdings: [tiny] }), 'EUR')).toBe(1n);
  const short = holding({ quantity: '-1', acquisitionPrice: '0.005' });
  expect(paidIn(statement({ holdings: [short] }), 'EUR')).toBe(-1n);
  expect(paidIn(statement({ holdings: [short, short, short] }), 'EUR')).toBe(-2n);
});

test('paid-in is absent for a missing price, a nominal quantity or another currency', () => {
  expect(paidIn(statement({ holdings: [holding(), holding({ acquisitionPrice: null, acquisitionCurrency: null })] }), 'EUR')).toBeNull();
  expect(paidIn(statement({ holdings: [holding({ quantityKind: 'nominal' })] }), 'EUR')).toBeNull();
  expect(paidIn(statement({ holdings: [holding({ acquisitionCurrency: 'USD' })] }), 'EUR')).toBeNull();
});

test('an empty depot has paid in zero', () => {
  expect(paidIn(statement({ holdings: [] }), 'EUR')).toBe(0n);
});

test('paid-in is absent for a non-decimal figure', () => {
  expect(paidIn(statement({ holdings: [holding({ acquisitionPrice: 'x' })] }), 'EUR')).toBeNull();
});

test('the statement at a day may be up to 6 days old, from the statement window start', () => {
  const sixDaysOld = statement({ statementDate: '2026-03-25' });
  expect(statementWindowStart('2026-03-31')).toBe('2026-03-25');
  expect(statementWindowStart('2026-03-03')).toBe('2026-02-25');
  expect(statementAt([sixDaysOld], '2026-03-31')).toBe(sixDaysOld);
});

test('a statement 7 days old or after the day is not used', () => {
  expect(statementAt([statement({ statementDate: '2026-03-24' })], '2026-03-31')).toBeNull();
  expect(statementAt([statement({ statementDate: '2026-04-01' })], '2026-03-31')).toBeNull();
  expect(statementAt([], '2026-03-31')).toBeNull();
});

test('the newest statement in range wins, then the newest observation', () => {
  const older = statement({ statementDate: '2026-03-27' });
  const newer = statement({ statementDate: '2026-03-30' });
  const reread = statement({ statementDate: '2026-03-30', observedAt: new Date('2026-04-02T06:00:00.000Z') });
  expect(statementAt([newer, older], '2026-03-31')).toBe(newer);
  expect(statementAt([older, newer], '2026-03-31')).toBe(newer);
  expect(statementAt([reread, newer, older], '2026-03-31')).toBe(reread);
  expect(statementAt([newer, reread, older], '2026-03-31')).toBe(reread);
});

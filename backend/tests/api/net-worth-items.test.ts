import { expect, test } from 'bun:test';
import type { DepotStatementFigures } from '../../src/net-worth/figures';
import {
  amountAt,
  currentAmount,
  currentSince,
  difference,
  figureAt,
  figureNow,
  figureSince,
  netWorthItems,
} from '../../src/read-api/net-worth-items';
import type { AccountFigures, DepotFigures } from '../../src/storage/postgres-net-worth-reads';
import { manualEntry, manualFigures } from '../fixtures/manual-figures';

const account: AccountFigures = {
  id: 'account',
  role: 'owner',
  loginId: 'login',
  sharedBy: null,
  bankCode: '50010517',
  iban: 'DE02500105170000000000',
  currency: 'USD',
  displayName: 'Daily',
  accountKind: null,
  through: '2026-01-31',
  current: { amountMinor: 700n, observedAt: new Date('2026-02-01T06:00:00Z') },
  lastCompleteSync: new Date('2026-02-01T06:00:00Z'),
  history: {
    closingDay: '2026-01-31',
    closingMinor: 600n,
    coverageFrom: '2026-01-01',
    dailySums: [{ day: '2026-01-20', amountMinor: 50n }],
  },
};

function statement(statementDate: string, totalMinor: bigint | null): DepotStatementFigures {
  return {
    statementDate,
    observedAt: new Date(`${statementDate}T18:00:00Z`),
    totalMinor,
    totalCurrency: totalMinor === null ? null : 'EUR',
    holdings: [],
  };
}

const manual = manualFigures('manual', {
  accountKind: 'securities',
  currency: 'USD',
  entries: [manualEntry('2026-01-10', 400n, 300n), manualEntry('2026-01-20', 450n)],
});

const depot: DepotFigures = {
  id: 'depot',
  role: 'viewer',
  loginId: 'login',
  sharedBy: null,
  bankCode: '50010517',
  depotNumber: '0000000045',
  displayName: 'Shares',
  statements: [statement('2026-01-25', 900n)],
  latest: statement('2026-02-09', 1000n),
  lastCompleteSync: new Date('2026-02-09T18:00:00Z'),
};

test('lists accounts, then depots, then manual accounts', () => {
  expect(netWorthItems([account], [depot], [manual]).map((item) => item.kind)).toEqual(['account', 'depot', 'manual']);
});

test('an account is valued by its current balance now and by its end-of-day balance at a day', () => {
  const [item] = netWorthItems([account], [], []);
  if (item === undefined) throw new Error('no item');
  expect(currentAmount(item)).toBe(700n);
  expect([amountAt(item, '2026-01-19'), amountAt(item, '2026-01-31'), amountAt(item, '2026-02-01')]).toEqual([550n, 600n, null]);
  expect(figureNow(item)).toEqual({ id: 'account', bucket: 'other', owned: true, currency: 'USD', amountMinor: 700n });
  expect(currentAmount({ kind: 'account', account: { ...account, current: null } })).toBeNull();
});

test('a depot is valued in the depot currency by its newest statement now and by a statement of the six days before a day', () => {
  const [item] = netWorthItems([], [depot], []);
  if (item === undefined) throw new Error('no item');
  expect(figureNow(item)).toEqual({ id: 'depot', bucket: 'investments', owned: false, currency: 'EUR', amountMinor: 1000n });
  expect(figureAt(item, '2026-01-31')).toMatchObject({ amountMinor: 900n });
  expect(figureAt(item, '2026-02-01')).toMatchObject({ amountMinor: null });
  expect(currentAmount({ kind: 'depot', depot: { ...depot, latest: null } })).toBeNull();
});

test('a depot has a current amount since a day only when it was read after that day', () => {
  const [item] = netWorthItems([], [depot], []);
  if (item === undefined) throw new Error('no item');
  expect([currentSince(item, '2026-02-08'), currentSince(item, '2026-02-09')]).toEqual([1000n, null]);
  expect(figureSince(item, '2026-02-09')).toMatchObject({ id: 'depot', amountMinor: null });
  expect(currentSince({ kind: 'depot', depot: { ...depot, latest: null } }, '2026-01-31')).toBeNull();
});

test('an account has its current amount since any day', () => {
  const [item] = netWorthItems([account], [], []);
  if (item === undefined) throw new Error('no item');
  expect(currentSince(item, '2026-03-31')).toBe(700n);
  expect(figureSince(item, '2026-03-31')).toEqual(figureNow(item));
});

test('a difference is absent when either side is absent', () => {
  expect([difference(5n, 3n), difference(null, 3n), difference(5n, null)]).toEqual([2n, null, null]);
});

test('a manual account is valued by its newest entry now and by the newest entry on or before a day', () => {
  const [item] = netWorthItems([], [], [manual]);
  if (item === undefined) throw new Error('no item');
  expect(currentAmount(item)).toBe(450n);
  expect([amountAt(item, '2026-01-09'), amountAt(item, '2026-01-10'), amountAt(item, '2026-01-19'), amountAt(item, '2026-03-01')]).toEqual([
    null,
    400n,
    400n,
    450n,
  ]);
  expect(figureNow(item)).toEqual({ id: 'manual', bucket: 'investments', owned: true, currency: 'USD', amountMinor: 450n });
  expect(figureAt(item, '2026-01-09')).toMatchObject({ amountMinor: null });
  expect(currentAmount({ kind: 'manual', manual: manualFigures('empty') })).toBeNull();
});

test('a manual account keeps its newest entry as the current amount since any day, even a day after that entry', () => {
  const [item] = netWorthItems([], [], [manual]);
  if (item === undefined) throw new Error('no item');
  expect([currentSince(item, '2026-01-15'), currentSince(item, '2026-01-31')]).toEqual([450n, 450n]);
  expect(figureSince(item, '2026-01-31')).toEqual(figureNow(item));
  expect(currentSince({ kind: 'manual', manual: manualFigures('empty') }, '2026-01-31')).toBeNull();
});

test('a manual account falls in the bucket of its kind and counts as owned only for its owner', () => {
  const kinds = ['checking', 'savings', 'securities', 'creditCard', 'cash'] as const;
  const items = netWorthItems(
    [],
    [],
    kinds.map((accountKind) => manualFigures(accountKind, { accountKind })),
  );
  expect(items.map((item) => figureNow(item).bucket)).toEqual(['cash', 'savings', 'investments', 'liabilities', 'cash']);
  const [viewed] = netWorthItems([], [], [manualFigures('viewed', { role: 'viewer' })]);
  if (viewed === undefined) throw new Error('no item');
  expect(figureNow(viewed).owned).toBe(false);
});

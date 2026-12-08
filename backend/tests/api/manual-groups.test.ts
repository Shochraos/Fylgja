import { expect, test } from 'bun:test';
import { netWorth } from '../../src/net-worth/net-worth-total';
import { manualGroups } from '../../src/read-api/manual-groups';
import { figureNow, type ManualItem } from '../../src/read-api/net-worth-items';
import type { ManualFigures } from '../../src/storage/postgres-manual-reads';
import { manualEntry, manualFigures } from '../fixtures/manual-figures';

const all = { investments: true, liabilities: true };
const monthEnd = '2026-01-31';
const bankA = { id: 'bank-a', name: 'A' };
const bankB = { id: 'bank-b', name: 'B' };

function item(manual: ManualFigures): ManualItem {
  return { kind: 'manual', manual };
}

function entryOf(manual: ManualFigures) {
  const [group] = manualGroups([item(manual)], [], monthEnd, all);
  const [entry] = group?.entries ?? [];
  if (entry === undefined) throw new Error('no entry');
  return entry;
}

test('one group per bank in the given order, banks without accounts included, then the group without a bank', () => {
  const items = [
    item(manualFigures('wallet', { entries: [manualEntry('2026-01-05', 10n)] })),
    item(manualFigures('giro', { bankId: 'BANK-A', accountKind: 'checking', entries: [manualEntry('2026-01-03', 20n)] })),
    item(manualFigures('depot', { bankId: 'bank-a', accountKind: 'securities', entries: [manualEntry('2026-01-09', 30n)] })),
  ];
  const groups = manualGroups(items, [bankB, bankA], monthEnd, all);
  expect(groups.map((group) => [group.bank?.id ?? null, group.lastEntryDay, group.entries.map((entry) => entry.manual.id)])).toEqual([
    ['bank-b', null, []],
    ['bank-a', '2026-01-09', ['giro', 'depot']],
    [null, '2026-01-05', ['wallet']],
  ]);
  expect(groups.map((group) => group.subtotals)).toEqual([
    [],
    [{ currency: 'EUR', amountMinor: 50n }],
    [{ currency: 'EUR', amountMinor: 10n }],
  ]);
});

test('no group without a bank when every account sits under a bank', () => {
  const items = [item(manualFigures('giro', { bankId: 'bank-a' }))];
  expect(manualGroups(items, [bankA], monthEnd, all).map((group) => group.bank)).toEqual([bankA]);
  expect(manualGroups([], [], monthEnd, all)).toEqual([]);
});

test('an account under a bank that is not listed lands in the group without a bank and still adds up', () => {
  const items = [
    item(manualFigures('giro', { bankId: 'BANK-A', accountKind: 'checking', entries: [manualEntry('2026-01-03', 20n)] })),
    item(manualFigures('stray', { bankId: 'bank-x', accountKind: 'savings', entries: [manualEntry('2026-01-12', 70n)] })),
  ];
  const groups = manualGroups(items, [bankA], monthEnd, all);
  expect(groups.map((group) => [group.bank?.id ?? null, group.lastEntryDay, group.entries.map((entry) => entry.manual.id)])).toEqual([
    ['bank-a', '2026-01-03', ['giro']],
    [null, '2026-01-12', ['stray']],
  ]);
  const subtotalSum = groups.flatMap((group) => group.subtotals).reduce((sum, { amountMinor }) => sum + amountMinor, 0n);
  const [total] = netWorth(items.map(figureNow), all).totals;
  expect([subtotalSum, total?.totalMinor]).toEqual([90n, 90n]);
});

test('an account excluded by an option is listed as not counted and stays out of the subtotals', () => {
  const items = [
    item(manualFigures('card', { accountKind: 'creditCard', entries: [manualEntry('2026-01-05', -70n)] })),
    item(manualFigures('wallet', { entries: [manualEntry('2026-01-05', 10n)] })),
  ];
  const [group] = manualGroups(items, [], monthEnd, { investments: true, liabilities: false });
  expect(group?.entries.map((entry) => [entry.manual.id, entry.counted])).toEqual([
    ['card', false],
    ['wallet', true],
  ]);
  expect(group?.subtotals).toEqual([{ currency: 'EUR', amountMinor: 10n }]);
});

test('the month change is the newest entry minus the entry at the month end', () => {
  const entries = [manualEntry('2026-01-31', 100n), manualEntry('2026-02-05', 150n)];
  expect(entryOf(manualFigures('giro', { entries })).monthChange).toBe(50n);
});

test('no entry on or before the month end gives no month change', () => {
  expect(entryOf(manualFigures('giro', { entries: [manualEntry('2026-02-01', 150n)] })).monthChange).toBeNull();
  expect(entryOf(manualFigures('empty')).monthChange).toBeNull();
});

test('a newest entry dated before the month end gives a month change of zero', () => {
  expect(entryOf(manualFigures('giro', { entries: [manualEntry('2026-01-20', 150n)] })).monthChange).toBe(0n);
});

test('a securities account shows the paid-in and the gain of its newest entry', () => {
  const entry = entryOf(manualFigures('depot', { accountKind: 'securities', entries: [manualEntry('2026-01-20', 100n, 80n)] }));
  expect(entry).toMatchObject({ balance: manualEntry('2026-01-20', 100n, 80n), paidIn: 80n, gain: 20n });
});

test('a securities account without a paid-in shows neither paid-in nor gain', () => {
  const entry = entryOf(manualFigures('depot', { accountKind: 'securities', entries: [manualEntry('2026-01-20', 100n)] }));
  expect(entry).toMatchObject({ paidIn: null, gain: null });
});

test('an account of another kind hides a stored paid-in', () => {
  const entry = entryOf(manualFigures('wallet', { accountKind: 'cash', entries: [manualEntry('2026-01-20', 100n, 80n)] }));
  expect(entry).toMatchObject({ balance: manualEntry('2026-01-20', 100n, 80n), paidIn: null, gain: null });
});

test('an account without entries has no balance, and its group has no last entry day and no subtotals', () => {
  const entry = entryOf(manualFigures('empty', { accountKind: 'savings' }));
  expect(entry).toMatchObject({ counted: true, balance: null, paidIn: null, gain: null, monthChange: null });
  const [group] = manualGroups([item(manualFigures('empty'))], [], monthEnd, all);
  expect(group).toMatchObject({ bank: null, lastEntryDay: null, subtotals: [] });
});

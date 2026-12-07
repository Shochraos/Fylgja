import { expect, test } from 'bun:test';
import type { DepotStatementFigures } from '../src/net-worth/figures';
import type { BankLoginJson } from '../src/read-api/bank-login-reads';
import { netWorthItems } from '../src/read-api/net-worth-items';
import { overviewOf } from '../src/read-api/overview-groups';
import type { AccountFigures, DepotFigures } from '../src/storage/postgres-net-worth-reads';
import { manualEntry, manualFigures } from './fixtures/manual-figures';

const all = { investments: true, liabilities: true };

function login(id: string): BankLoginJson {
  return {
    id,
    bank: 'ing',
    label: 'ING',
    credentials: 'stored',
    authHalted: false,
    approvalNeededSince: null,
    webSignIn: null,
    interrupted: false,
    run: null,
    lastRun: null,
    accounts: [],
    depots: [],
  };
}

function account(id: string, overrides: Partial<AccountFigures> = {}): AccountFigures {
  return {
    id,
    role: 'owner',
    loginId: 'login',
    bankCode: '50010517',
    iban: 'DE02500105170000000000',
    currency: 'EUR',
    displayName: id,
    accountKind: 'checking',
    through: null,
    current: { amountMinor: 100n, observedAt: new Date('2026-02-01T06:00:00Z') },
    lastCompleteSync: new Date('2026-02-01T06:00:00Z'),
    history: null,
    ...overrides,
  };
}

function statement(statementDate: string, observedAt: string): DepotStatementFigures {
  return { statementDate, observedAt: new Date(observedAt), totalMinor: 500n, totalCurrency: 'EUR', holdings: [] };
}

function depot(id: string, latest: DepotStatementFigures | null): DepotFigures {
  return {
    id,
    role: 'owner',
    loginId: 'login',
    bankCode: '50010517',
    depotNumber: '0000000045',
    displayName: id,
    statements: latest === null ? [] : [latest],
    latest,
    lastCompleteSync: latest?.observedAt ?? null,
  };
}

test('a bank without counted items keeps the last complete sync of its items and has no subtotals', () => {
  const items = netWorthItems([account('card', { accountKind: 'creditCard' })], [], []);
  const overview = overviewOf(items, [login('login'), login('other')], [], '2026-01-31', { investments: true, liabilities: false });
  expect(overview.banks.map((bank) => [bank.loginId, bank.lastCompleteSync, bank.subtotals, bank.entries.length])).toEqual([
    ['login', new Date('2026-02-01T06:00:00Z'), [], 1],
    ['other', null, [], 0],
  ]);
  expect(overview.netWorth.totals).toEqual([]);
});

test('a never-read depot keeps the bank without a last complete sync whether investments count or not', () => {
  const items = netWorthItems([account('daily')], [depot('shares', null)], []);
  for (const investments of [true, false]) {
    const [bank] = overviewOf(items, [login('login')], [], '2026-01-31', { investments, liabilities: true }).banks;
    expect(bank?.lastCompleteSync).toBeNull();
  }
});

test('a depot not read since the month end has no month change and is listed as change missing', () => {
  const stale = statement('2026-01-28', '2026-01-28T18:00:00Z');
  const items = netWorthItems([account('daily', { current: null })], [depot('shares', stale)], []);
  const overview = overviewOf(items, [login('login')], [], '2026-01-31', all);
  expect(overview.banks[0]?.entries.find((entry) => entry.kind === 'depot')?.monthChange).toBeNull();
  expect(overview.change).toEqual({ changes: [], missing: ['daily', 'shares'] });
  expect(overview.netWorth.totals.map(({ totalMinor }) => totalMinor)).toEqual([500n]);
});

test('a depot read on the first of the month with the last trading day statement has a numeric month change', () => {
  const items = netWorthItems([], [depot('shares', statement('2026-01-30', '2026-02-01T06:00:00Z'))], []);
  const overview = overviewOf(items, [login('login')], [], '2026-01-31', all);
  expect(overview.banks[0]?.entries[0]?.monthChange).toBe(0n);
  expect(overview.change).toEqual({ changes: [{ currency: 'EUR', amountMinor: 0n }], missing: [] });
});

test('subtotals are per currency and skip items without a current figure', () => {
  const items = netWorthItems(
    [
      account('euro'),
      account('dollar', { currency: 'USD', current: { amountMinor: 7n, observedAt: new Date() } }),
      account('none', { current: null }),
    ],
    [],
    [],
  );
  const [bank] = overviewOf(items, [login('login')], [], '2026-01-31', all).banks;
  expect(bank?.subtotals).toEqual([
    { currency: 'EUR', amountMinor: 100n },
    { currency: 'USD', amountMinor: 7n },
  ]);
});

test('viewer items group by bank code in first-seen order and never enter a bank group', () => {
  const items = netWorthItems(
    [
      account('a', { role: 'viewer', bankCode: '2' }),
      account('b', { role: 'viewer', bankCode: '1' }),
      account('c', { role: 'viewer', bankCode: '2' }),
    ],
    [],
    [],
  );
  const overview = overviewOf(items, [login('login')], [], '2026-01-31', all);
  expect(
    overview.shared.map((group) => [group.bankCode, group.entries.map((entry) => entry.kind === 'account' && entry.account.id)]),
  ).toEqual([
    ['2', ['a', 'c']],
    ['1', ['b']],
  ]);
  expect(overview.banks[0]?.entries).toEqual([]);
  expect(overview.netWorth.totals).toEqual([]);
});

test('an owned item of a login the user does not hold forms its own bank group without login state and counts', () => {
  const items = netWorthItems([account('held'), account('unheld', { loginId: 'gone' })], [], []);
  const overview = overviewOf(items, [login('login')], [], '2026-01-31', all);
  expect(
    overview.banks.map((bank) => [
      bank.loginId,
      bank.login?.id ?? null,
      bank.entries.map((entry) => entry.kind === 'account' && entry.account.id),
    ]),
  ).toEqual([
    ['login', 'login', ['held']],
    ['gone', null, ['unheld']],
  ]);
  expect(overview.banks.map((bank) => bank.entries.map((entry) => entry.counted))).toEqual([[true], [true]]);
  expect(overview.shared).toEqual([]);
  expect(overview.banks.flatMap((bank) => bank.subtotals)).toEqual([
    { currency: 'EUR', amountMinor: 100n },
    { currency: 'EUR', amountMinor: 100n },
  ]);
  expect(overview.netWorth.totals.map(({ currency, totalMinor }) => [currency, totalMinor])).toEqual([['EUR', 200n]]);
});

test('an empty depot shows value, paid-in and gain of zero', () => {
  const empty = { ...statement('2026-01-30', '2026-02-01T06:00:00Z'), totalMinor: null, totalCurrency: null };
  const [entry] =
    overviewOf(netWorthItems([], [depot('shares', empty)], []), [login('login')], [], '2026-01-31', all).banks[0]?.entries ?? [];
  expect(entry).toMatchObject({ value: { amountMinor: 0n, statementDate: '2026-01-30' }, paidIn: 0n, gain: 0n });
});

test('bank and manual subtotals add up to the net worth for every item class, and each item lands in its group', () => {
  const items = netWorthItems(
    [
      account('held', { current: { amountMinor: 1000n, observedAt: new Date('2026-02-01T06:00:00Z') } }),
      account('unheld', { loginId: 'gone', accountKind: 'savings' }),
      account('viewed', { role: 'viewer', bankCode: '2' }),
    ],
    [],
    [
      manualFigures('depot', { bankId: 'BANK-A', accountKind: 'securities', entries: [manualEntry('2026-01-20', 5000n, 4000n)] }),
      manualFigures('wallet', { accountKind: 'cash', entries: [manualEntry('2026-01-25', 30n)] }),
      manualFigures('empty', { bankId: 'bank-a', accountKind: 'savings' }),
      manualFigures('card', { bankId: 'bank-a', accountKind: 'creditCard', entries: [manualEntry('2026-01-28', -400n)] }),
    ],
  );
  const banks = [
    { id: 'bank-a', name: 'A' },
    { id: 'bank-b', name: 'B' },
  ];
  const overview = overviewOf(items, [login('login')], banks, '2026-01-31', { investments: true, liabilities: false });
  const ids = (entries: readonly { kind: string; account?: { id: string }; manual?: { id: string } }[]) =>
    entries.map((entry) => entry.account?.id ?? entry.manual?.id);
  expect(overview.banks.map((bank) => [bank.loginId, bank.login?.id ?? null, ids(bank.entries)])).toEqual([
    ['login', 'login', ['held']],
    ['gone', null, ['unheld']],
  ]);
  expect(overview.shared.map((group) => [group.bankCode, ids(group.entries)])).toEqual([['2', ['viewed']]]);
  expect(overview.manual.map((group) => [group.bank?.id ?? null, group.lastEntryDay, ids(group.entries)])).toEqual([
    ['bank-a', '2026-01-28', ['depot', 'empty', 'card']],
    ['bank-b', null, []],
    [null, '2026-01-25', ['wallet']],
  ]);
  expect(overview.manual[1]?.subtotals).toEqual([]);
  expect(overview.manual[0]?.entries.map((entry) => [entry.manual.id, entry.counted])).toEqual([
    ['depot', true],
    ['empty', true],
    ['card', false],
  ]);
  expect(overview.shared[0]?.entries.map((entry) => entry.counted)).toEqual([false]);
  expect(overview.netWorth.missing).toEqual(['empty']);
  const sums = new Map<string, bigint>();
  for (const group of [...overview.banks, ...overview.manual])
    for (const { currency, amountMinor } of group.subtotals) sums.set(currency, (sums.get(currency) ?? 0n) + amountMinor);
  expect(overview.netWorth.totals.map(({ currency, totalMinor }) => [currency, totalMinor])).toEqual([['EUR', 6130n]]);
  expect([...sums]).toEqual([['EUR', 6130n]]);
  for (const { totalMinor, split } of overview.netWorth.totals)
    expect(Object.values(split).reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n)).toBe(totalMinor);
  expect(overview.netWorth.totals[0]?.split).toEqual({ cash: 1030n, savings: 100n, investments: 5000n, liabilities: null, other: null });
});

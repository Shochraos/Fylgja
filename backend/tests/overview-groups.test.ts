import { expect, test } from 'bun:test';
import type { BankLoginJson } from '../src/read-api/bank-login-reads';
import { netWorthItems } from '../src/read-api/net-worth-items';
import { overviewOf } from '../src/read-api/overview-groups';
import type { AccountFigures } from '../src/storage/postgres-net-worth-reads';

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

test('a bank without counted items has no last complete sync and no subtotals', () => {
  const items = netWorthItems([account('card', { accountKind: 'creditCard' })], []);
  const overview = overviewOf(items, [login('login'), login('other')], '2026-01-31', { investments: true, liabilities: false });
  expect(overview.banks.map((bank) => [bank.loginId, bank.lastCompleteSync, bank.subtotals, bank.entries.length])).toEqual([
    ['login', null, [], 1],
    ['other', null, [], 0],
  ]);
  expect(overview.netWorth.totals).toEqual([]);
});

test('subtotals are per currency and skip items without a current figure', () => {
  const items = netWorthItems(
    [
      account('euro'),
      account('dollar', { currency: 'USD', current: { amountMinor: 7n, observedAt: new Date() } }),
      account('none', { current: null }),
    ],
    [],
  );
  const [bank] = overviewOf(items, [login('login')], '2026-01-31', all).banks;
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
  );
  const overview = overviewOf(items, [login('login')], '2026-01-31', all);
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
  const items = netWorthItems([account('held'), account('unheld', { loginId: 'gone' })], []);
  const overview = overviewOf(items, [login('login')], '2026-01-31', all);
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

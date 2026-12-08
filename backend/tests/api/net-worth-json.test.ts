import { expect, test } from 'bun:test';
import { overviewResponse } from '../../src/http/net-worth-schemas';
import { netWorthItems } from '../../src/read-api/net-worth-items';
import { overviewJson } from '../../src/read-api/net-worth-json';
import { type Overview, overviewOf } from '../../src/read-api/overview-groups';
import { manualEntry, manualFigures } from '../fixtures/manual-figures';

const split = { cash: 5n, savings: null, investments: null, liabilities: null, other: null };

const overview: Overview = {
  banks: [{ loginId: 'gone', login: null, lastCompleteSync: null, subtotals: [{ currency: 'EUR', amountMinor: 5n }], entries: [] }],
  shared: [],
  manual: [],
  netWorth: {
    totals: [
      { currency: 'EUR', totalMinor: 5n, split },
      { currency: 'USD', totalMinor: 7n, split: { ...split, cash: 7n } },
    ],
    missing: [],
  },
  change: { changes: [{ currency: 'EUR', amountMinor: 1n }], missing: ['dollar'] },
};

test('a group without login state shows the login ID with login null and its figures', () => {
  expect(overviewJson(overview).banks).toEqual([
    { id: 'gone', login: null, lastCompleteSync: null, subtotals: [{ amountMinor: '5', currency: 'EUR' }], items: [] },
  ]);
});

test('a group of owned items on no held login shows a null ID, no login state and its bank code', () => {
  const json = overviewJson({
    ...overview,
    banks: [{ loginId: null, bankCode: '50010517', login: null, lastCompleteSync: null, subtotals: [], entries: [] }],
  });
  expect(json.banks).toEqual([{ id: null, login: null, bankCode: '50010517', lastCompleteSync: null, subtotals: [], items: [] }]);
  expect(overviewResponse.safeParse(json).success).toBe(true);
});

test('shared groups show their sharer and items of every kind with sharedBy, and no item shows a login ID', () => {
  const bob = { username: 'bob', displayName: 'Bob' };
  const observedAt = new Date('2026-02-01T06:00:00Z');
  const items = netWorthItems(
    [
      {
        id: 'joint',
        role: 'owner',
        loginId: 'held-login',
        sharedBy: bob,
        bankCode: '50010517',
        iban: 'DE02500105170000000000',
        currency: 'EUR',
        displayName: 'Joint',
        accountKind: 'checking',
        through: null,
        current: { amountMinor: 5n, observedAt },
        lastCompleteSync: observedAt,
        history: null,
      },
      {
        id: 'viewed',
        role: 'viewer',
        loginId: null,
        sharedBy: bob,
        bankCode: '50010517',
        iban: 'DE02500105170000000001',
        currency: 'EUR',
        displayName: 'Viewed',
        accountKind: null,
        through: null,
        current: null,
        lastCompleteSync: null,
        history: null,
      },
    ],
    [
      {
        id: 'shares',
        role: 'viewer',
        loginId: null,
        sharedBy: bob,
        bankCode: '50010517',
        depotNumber: '45',
        displayName: 'Shares',
        statements: [],
        latest: null,
        lastCompleteSync: null,
      },
    ],
    [manualFigures('wallet', { role: 'viewer', sharedBy: null })],
  );
  const json = overviewJson(overviewOf(items, [], [], '2026-01-31', { investments: true, liabilities: true }));
  expect(json.banks.map((bank) => [bank.id, bank.items.map((item) => [item.id, item.sharedBy])])).toEqual([
    ['held-login', [['joint', bob]]],
  ]);
  expect(json.shared).toEqual([
    {
      sharedBy: bob,
      items: [
        expect.objectContaining({ kind: 'account', id: 'viewed', role: 'viewer', sharedBy: bob, counted: false }),
        expect.objectContaining({ kind: 'depot', id: 'shares', role: 'viewer', sharedBy: bob, counted: false }),
      ],
    },
    { sharedBy: null, items: [expect.objectContaining({ kind: 'manual', id: 'wallet', role: 'viewer', sharedBy: null, counted: false })] },
  ]);
  expect(JSON.stringify([...json.banks.flatMap((bank) => bank.items), ...json.shared.flatMap((group) => group.items)])).not.toContain(
    'login',
  );
  expect(overviewResponse.safeParse(json).success).toBe(true);
});

test('a bucket without items is null in the split and a currency without a change has no changeSinceMonthEnd', () => {
  const json = overviewJson(overview);
  expect(json.netWorth.totals).toEqual([
    {
      currency: 'EUR',
      total: { amountMinor: '5', currency: 'EUR' },
      changeSinceMonthEnd: { amountMinor: '1', currency: 'EUR' },
      split: { cash: { amountMinor: '5', currency: 'EUR' }, savings: null, investments: null, liabilities: null, other: null },
    },
    {
      currency: 'USD',
      total: { amountMinor: '7', currency: 'USD' },
      changeSinceMonthEnd: null,
      split: { cash: { amountMinor: '7', currency: 'USD' }, savings: null, investments: null, liabilities: null, other: null },
    },
  ]);
  expect(json.netWorth.changeMissing).toEqual(['dollar']);
  expect(overviewResponse.safeParse(json).success).toBe(true);
});

test('manual groups show their bank, last entry day, subtotals and items with balance, paid-in, gain and month change', () => {
  const items = netWorthItems(
    [],
    [],
    [
      manualFigures('depot', {
        bankId: 'bank-a',
        accountKind: 'securities',
        currency: 'USD',
        displayName: 'Broker',
        entries: [manualEntry('2026-01-20', 900n, 1000n), manualEntry('2026-02-02', 1200n, 1000n)],
      }),
      manualFigures('card', { bankId: 'bank-a', accountKind: 'creditCard', entries: [manualEntry('2026-01-20', -50n)] }),
      manualFigures('wallet'),
    ],
  );
  const json = overviewJson(overviewOf(items, [], [{ id: 'bank-a', name: 'A' }], '2026-01-31', { investments: true, liabilities: false }));
  expect(json.manual).toEqual([
    {
      bank: { id: 'bank-a', name: 'A' },
      lastEntryDay: '2026-02-02',
      subtotals: [{ amountMinor: '1200', currency: 'USD' }],
      items: [
        {
          kind: 'manual',
          id: 'depot',
          displayName: 'Broker',
          accountKind: 'securities',
          currency: 'USD',
          role: 'owner',
          sharedBy: null,
          counted: true,
          balance: { amountMinor: '1200', currency: 'USD', day: '2026-02-02' },
          paidIn: { amountMinor: '1000', currency: 'USD' },
          gain: { amountMinor: '200', currency: 'USD' },
          monthChange: { amountMinor: '300', currency: 'USD' },
        },
        {
          kind: 'manual',
          id: 'card',
          displayName: 'card',
          accountKind: 'creditCard',
          currency: 'EUR',
          role: 'owner',
          sharedBy: null,
          counted: false,
          balance: { amountMinor: '-50', currency: 'EUR', day: '2026-01-20' },
          paidIn: null,
          gain: null,
          monthChange: { amountMinor: '0', currency: 'EUR' },
        },
      ],
    },
    {
      bank: null,
      lastEntryDay: null,
      subtotals: [],
      items: [
        {
          kind: 'manual',
          id: 'wallet',
          displayName: 'wallet',
          accountKind: 'cash',
          currency: 'EUR',
          role: 'owner',
          sharedBy: null,
          counted: true,
          balance: null,
          paidIn: null,
          gain: null,
          monthChange: null,
        },
      ],
    },
  ]);
  expect(json.netWorth.missing).toEqual(['wallet']);
  expect(overviewResponse.safeParse(json).success).toBe(true);
});

import { expect, test } from 'bun:test';
import { accountJson, amountJson, depotJson, holdingJson, pendingJson, runJson, statementDetailJson } from '../../src/read-api/read-json';

const observedAt = new Date('2026-01-31T12:00:00.000Z');

test('amountJson writes minor units as exact decimal strings', () => {
  expect(amountJson(9_007_199_254_740_993n, 'EUR')).toEqual({ amountMinor: '9007199254740993', currency: 'EUR' });
  expect(amountJson(-1n, 'USD')).toEqual({ amountMinor: '-1', currency: 'USD' });
  expect(amountJson(0n, 'EUR')).toEqual({ amountMinor: '0', currency: 'EUR' });
});

test('accountJson writes null for missing balance, checkpoint and run', () => {
  const account = {
    id: 'a',
    role: 'owner',
    bankCode: '50010517',
    iban: 'DE02',
    currency: 'EUR',
    displayName: 'Giro',
    accountKind: null,
    loginId: 'l',
    synced: true,
    sharedBy: null,
    balance: null,
    through: null,
    lastRun: null,
  } as const;
  expect(accountJson(account)).toEqual({ kind: 'account', ...account });
});

test('accountJson writes timestamps as ISO strings', () => {
  const json = accountJson({
    id: 'a',
    role: 'viewer',
    bankCode: '50010517',
    iban: 'DE02',
    currency: 'EUR',
    displayName: 'Giro',
    accountKind: 'creditCard',
    loginId: null,
    synced: false,
    sharedBy: { username: 'bob', displayName: 'Bob' },
    balance: { amountMinor: -5n, currency: 'EUR', observedAt },
    through: '2026-01-31',
    lastRun: { startedAt: observedAt, finishedAt: null, result: null, reason: null },
  });
  expect(json.balance).toEqual({ amountMinor: '-5', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' });
  expect(json.lastRun).toEqual({ startedAt: '2026-01-31T12:00:00.000Z', finishedAt: null, result: null, reason: null });
  expect(json).toMatchObject({
    displayName: 'Giro',
    accountKind: 'creditCard',
    loginId: null,
    synced: false,
    sharedBy: { username: 'bob', displayName: 'Bob' },
  });
});

test('pendingJson and runJson keep only public fields', () => {
  const pending = {
    position: 1,
    bookingDate: null,
    valueDate: '2026-01-02',
    amountMinor: 7n,
    currency: 'EUR',
    description: null,
    bankReference: 'r',
  };
  expect(pendingJson(pending)).toEqual({ ...pending, amountMinor: '7' });
  const run = {
    startedAt: observedAt,
    finishedAt: observedAt,
    windowFrom: '2026-01-01',
    windowTo: '2026-01-31',
    result: 'failed',
    reason: 'x',
    added: null,
  };
  expect(runJson(run)).toEqual({ ...run, startedAt: observedAt.toISOString(), finishedAt: observedAt.toISOString() });
});

test('depot JSON keeps decimal strings and writes absent totals and values as null', () => {
  const statement = { id: 3, statementDate: '2026-01-31', observedAt, totalMinor: null, totalCurrency: null, holdingCount: 1 };
  const depot = {
    id: 'd',
    role: 'owner',
    bankCode: '50010517',
    depotNumber: '45',
    displayName: 'Shares',
    loginId: 'l',
    synced: true,
    sharedBy: null,
  } as const;
  expect(depotJson({ ...depot, latest: null })).toEqual({
    kind: 'depot',
    id: 'd',
    role: 'owner',
    bankCode: '50010517',
    depotNumber: '45',
    displayName: 'Shares',
    loginId: 'l',
    synced: true,
    sharedBy: null,
    latest: null,
  });
  const viewed = depotJson({ ...depot, role: 'viewer', loginId: null, sharedBy: { username: 'bob', displayName: 'Bob' }, latest: null });
  expect(viewed).toMatchObject({ loginId: null, synced: true, sharedBy: { username: 'bob', displayName: 'Bob' } });
  expect(depotJson({ ...depot, latest: statement }).latest).toEqual({
    statementDate: '2026-01-31',
    observedAt: '2026-01-31T12:00:00.000Z',
    total: null,
    holdingCount: 1,
  });
  const holding = {
    position: 1,
    isin: 'DE0005190003',
    wkn: null,
    name: null,
    quantity: '0.000001',
    quantityKind: 'units',
    price: '12345678901234567890.123456',
    priceKind: 'amount',
    priceCurrency: 'EUR',
    priceDate: '2026-01-30',
    valueMinor: 9_007_199_254_740_993n,
    valueCurrency: 'EUR',
    acquisitionPrice: null,
    acquisitionCurrency: null,
  } as const;
  const { valueMinor: _value, valueCurrency: _currency, ...rest } = holding;
  expect(holdingJson(holding)).toEqual({ ...rest, value: { amountMinor: '9007199254740993', currency: 'EUR' } });
  expect(statementDetailJson(undefined)).toEqual({ statement: null, holdings: [] });
  expect(statementDetailJson({ statement, holdings: [] }).statement).toMatchObject({ id: '3', total: null });
});

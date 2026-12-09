import { expect, test } from 'bun:test';
import type { BankAccount } from 'lib-fints';
import { FinTSConfig, finTsAccountTypeToEnum } from 'lib-fints';
import { fakeIng, foreignCurrency, otherBankCode, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import type { AccountSummary, DiagnosticEvent } from '../../src/banking/fints/ing-reader';
import { summarizeAccount } from '../../src/banking/fints/ing-reader';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import {
  accountEvents,
  checking,
  everyObjectFrozen,
  type Format,
  failedFields,
  json,
  orderExchanges,
  savings,
  trace,
  untyped,
} from '../fixtures/reader-trace';

const statementFailure = { kind: 'incomplete', reason: 'replyUncorrelated' } as const;

type Summary = Omit<AccountSummary, 'kind'>;
const repeated = (summary: AccountSummary) => (events: readonly DiagnosticEvent[]) =>
  Array.from({ length: orderExchanges(events).length + 1 }, () => summary);

test.each([
  [
    'savings-without-orders',
    'refused',
    { type: 'SavingsAccount', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'missing' },
  ],
  [
    'fixed-deposit',
    'refused',
    { type: 'FixedDepositAccount', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'ok' },
  ],
  [
    'foreign-currency',
    'refused',
    { type: 'CheckingAccount', typeRule: 'ok', iban: 'ok', currency: 'other', bank: 'ok', national: 'ok', orders: 'ok' },
  ],
  [
    'other-bank',
    'refused',
    { type: 'CheckingAccount', typeRule: 'ok', iban: 'ok', currency: 'EUR', bank: 'mismatch', national: 'ok', orders: 'ok' },
  ],
  [
    'type-other',
    'refused',
    { type: 'Miscellaneous', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'ok' },
  ],
  [
    'type-absent-without-statements',
    'refused',
    { type: 'absent', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'missing' },
  ],
  [
    'type-absent-without-balance',
    'refused',
    { type: 'absent', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'missing' },
  ],
  ['type-absent', 'complete', untyped],
  ['savings', 'complete', savings],
] as const)('%s: summarizes the account with labels only', async (scenario, outcome, expected) => {
  for (const format of ['mt940', 'camt'] as const) {
    const { result, events } = await trace(scenario, format);
    if (outcome === 'refused') {
      const summary: unknown = { kind: 'account', ...(expected as Summary) };
      expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'accountNotSupported' });
      expect(accountEvents(events) as unknown[]).toEqual([summary]);
      expect(events.at(-1) as unknown).toEqual(summary);
    } else {
      expect(result.kind).toBe('complete');
      expect(orderExchanges(events).length).toBeGreaterThan(0);
      expect(accountEvents(events)).toEqual(repeated(expected as AccountSummary)(events));
      for (const order of orderExchanges(events)) expect(events[events.indexOf(order) - 1] as unknown).toEqual(expected);
      expect(failedFields(expected as AccountSummary)).toEqual([]);
    }
    expect(events.some((event) => event.kind === 'failure')).toBe(false);
    expect(events.every(everyObjectFrozen)).toBe(true);
    const text = JSON.stringify(events);
    for (const secret of [fakeIng.iban, '0000000042', privateCanary, fakeIng.userId, foreignCurrency, otherBankCode])
      expect(text).not.toContain(secret);
  }
});

test.each(['mt940', 'camt'] as const)(
  '%s: summarizes the account again before the order it stops, and before a later failure',
  async (format: Format) => {
    const withdrawn = await trace('type-absent-withdrawn', format);
    expect(withdrawn.result).toEqual({ kind: 'incomplete', reason: 'accountNotSupported' });
    const changed = { ...untyped, typeRule: 'unsupported', orders: 'missing' } as const;
    expect(accountEvents(withdrawn.events)).toEqual([untyped, changed]);
    expect(withdrawn.events.at(-1)).toEqual(changed);
    expect(withdrawn.events.some((event) => event.kind === 'failure')).toBe(false);

    const missing = await trace('checking-without-statements', format);
    expect(missing.result).toEqual({ kind: 'failed', authRejected: false, reason: 'ordersUnavailable' });
    expect(accountEvents(missing.events)).toEqual([{ ...checking, orders: 'missing' }]);

    const uncorrelated = await trace('uncorrelated', format);
    expect(uncorrelated.result).toEqual(statementFailure);
    const failure = uncorrelated.events.findIndex((event) => event.kind === 'failure');
    expect(failure).toBe(uncorrelated.events.length - 1);
    expect(uncorrelated.events.slice(0, failure).filter((event) => event.kind === 'account').length).toBeGreaterThan(0);
    expect(accountEvents(uncorrelated.events).every((event) => json(event) === json(checking))).toBe(true);
  },
);

const otherIban = 'DE43500105170000000041';
const selected = { iban: fakeIng.iban, accountNumber: '0000000042', subAccountId: undefined };
const listed = {
  iban: fakeIng.iban,
  accountNumber: '42',
  bank: { bankId: '50010517', country: 280 },
  accountType: 'CheckingAccount',
  accountTypeCode: 1,
  currency: 'EUR',
  holder1: privateCanary,
  allowedTransactions: [
    { transId: 'HKSAL', numSignatures: 1 },
    { transId: 'HKKAZ', numSignatures: 1 },
  ],
};
const permissions = (...transIds: string[]) => transIds.map((transId) => ({ transId, numSignatures: 1 }));
const configListing = (...accounts: unknown[]) => {
  const config = FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, '50010517');
  const bankAccounts: BankAccount[] = [];
  for (const account of accounts) Reflect.apply(Array.prototype.push, bankAccounts, [account]);
  config.bankingInformation.upd = { version: 1, usage: 0, bankAccounts };
  return config;
};
const withoutTypeCode = (code: number | undefined) => {
  const candidate = { ...listed, accountType: finTsAccountTypeToEnum(code ?? 0) };
  Reflect.deleteProperty(candidate, 'accountTypeCode');
  return candidate;
};

test.each([
  ['a listed checking account', listed, checking, true],
  ['another IBAN', { ...listed, iban: otherIban }, { ...checking, iban: 'mismatch' }, true],
  ['a malformed IBAN', { ...listed, iban: 42 }, { ...checking, iban: 'mismatch' }, true],
  ['a missing IBAN', { ...listed, iban: undefined }, { ...checking, iban: 'absent' }, true],
  ['an unknown type label', { ...listed, accountType: privateCanary }, { ...checking, type: 'absent' }, true],
  ['a raw account type number', { ...listed, accountType: 10 }, { ...checking, type: 'absent' }, true],
  ['a missing type', { ...listed, accountType: undefined }, { ...checking, type: 'absent' }, true],
  ['a missing type code', { ...listed, accountTypeCode: undefined }, { ...checking, type: 'absent' }, true],
  [
    'a missing type code and label',
    { ...listed, accountType: 'Miscellaneous', accountTypeCode: undefined },
    { ...checking, type: 'absent' },
    true,
  ],
  [
    'an other type code',
    { ...listed, accountType: 'Miscellaneous', accountTypeCode: 93 },
    { ...checking, type: 'Miscellaneous', typeRule: 'unsupported' },
    true,
  ],
  [
    'a savings type code with read orders',
    { ...listed, accountType: 'SavingsAccount', accountTypeCode: 10 },
    { ...checking, type: 'SavingsAccount' },
    true,
  ],
  [
    'a savings type code without statement orders',
    { ...listed, accountType: 'SavingsAccount', accountTypeCode: 10, allowedTransactions: permissions('HKSAL') },
    { ...checking, type: 'SavingsAccount', typeRule: 'unsupported', orders: 'missing' },
    true,
  ],
  ['the miscellaneous type', { ...listed, accountType: 'Miscellaneous' }, { ...checking, type: 'Miscellaneous' }, true],
  ['a savings type', { ...listed, accountType: 'SavingsAccount' }, { ...checking, type: 'SavingsAccount' }, true],
  ['another currency', { ...listed, currency: foreignCurrency }, { ...checking, currency: 'other' }, true],
  ['a lower-case euro', { ...listed, currency: 'eur' }, { ...checking, currency: 'other' }, true],
  ['a missing currency', { ...listed, currency: undefined }, { ...checking, currency: 'absent' }, true],
  ['a missing bank', { ...listed, bank: undefined }, { ...checking, bank: 'absent' }, true],
  ['another bank code', { ...listed, bank: { bankId: otherBankCode, country: 280 } }, { ...checking, bank: 'mismatch' }, true],
  ['another country', { ...listed, bank: { bankId: '50010517', country: 276 } }, { ...checking, bank: 'mismatch' }, true],
  ['a malformed bank', { ...listed, bank: privateCanary }, { ...checking, bank: 'mismatch' }, true],
  ['another account number', { ...listed, accountNumber: '41' }, { ...checking, national: 'mismatch' }, true],
  ['another sub-account', { ...listed, subAccountId: privateCanary }, { ...checking, national: 'mismatch' }, true],
  ['a missing account number', { ...listed, accountNumber: undefined }, { ...checking, national: 'mismatch' }, true],
  ['an entry with only CAMT statements', { ...listed, allowedTransactions: permissions('HKSAL', 'HKCAZ') }, checking, true],
  [
    'an entry without the balance order',
    { ...listed, allowedTransactions: permissions('HKKAZ', 'HKCAZ') },
    { ...checking, orders: 'missing' },
    true,
  ],
  [
    'an entry without statement orders',
    { ...listed, allowedTransactions: permissions('HKSAL', 'HKSPA') },
    { ...checking, orders: 'missing' },
    true,
  ],
  ['an entry without orders', { ...listed, allowedTransactions: undefined }, { ...checking, orders: 'missing' }, true],
  ['an entry outside the bank parameters', listed, { ...checking, orders: 'missing' }, false],
  [
    'a savings label without the type code property',
    withoutTypeCode(10),
    { ...checking, type: 'SavingsAccount', typeRule: 'unsupported' },
    true,
  ],
  [
    'an other label without the type code property',
    withoutTypeCode(90),
    { ...checking, type: 'Miscellaneous', typeRule: 'unsupported' },
    true,
  ],
  [
    'no label without the type code property',
    withoutTypeCode(undefined),
    { ...checking, type: 'Miscellaneous', typeRule: 'unsupported' },
    true,
  ],
  ['a checking label without the type code property', withoutTypeCode(1), checking, true],
  [
    'no record',
    privateCanary,
    {
      kind: 'account',
      type: 'absent',
      typeRule: 'unsupported',
      iban: 'absent',
      currency: 'absent',
      bank: 'absent',
      national: 'mismatch',
      orders: 'missing',
    },
    false,
  ],
] as const)('summarizes %s with labels only', (_name, candidate, expected, inParameters) => {
  const config = inParameters ? configListing(candidate) : configListing(...(typeof candidate === 'object' ? [{ ...candidate }] : []));
  const summary = summarizeAccount(candidate, selected, config);
  expect(summary).toEqual(expected);
  expect(everyObjectFrozen(summary)).toBe(true);
  const text = JSON.stringify(summary);
  for (const secret of [privateCanary, foreignCurrency, otherBankCode, fakeIng.iban, otherIban, '0000000042', '93'])
    expect(text).not.toContain(secret);
});

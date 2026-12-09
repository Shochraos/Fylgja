import { describe, expect, test } from 'bun:test';
import type { BankAccount } from 'lib-fints';
import { FinTSConfig, finTsAccountTypeToEnum } from 'lib-fints';
import { fakeIng, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { matchesSupportedAccount } from '../../src/banking/fints/ing-reader';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';

describe('matchesSupportedAccount', () => {
  const selected = { iban: fakeIng.iban, accountNumber: '0000000042', subAccountId: undefined };
  const permissions = (...orders: string[]) => orders.map((transId) => ({ transId, numSignatures: 1 }));
  const entry = (accountTypeCode: number | undefined, ...orders: string[]): BankAccount => ({
    accountNumber: '0000000042',
    bank: { bankId: '50010517', country: 280 },
    iban: fakeIng.iban,
    customerId: fakeIng.userId,
    accountType: finTsAccountTypeToEnum(accountTypeCode ?? 0),
    accountTypeCode,
    currency: 'EUR',
    holder1: privateCanary,
    allowedTransactions: permissions(...orders),
  });
  const configWith = (...accounts: BankAccount[]) => {
    const config = FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, '50010517');
    config.bankingInformation.upd = { version: 1, usage: 0, bankAccounts: accounts };
    return config;
  };
  const listed = (account: BankAccount) => matchesSupportedAccount(account, selected, configWith(account));

  test.each([1, 9])('accepts the checking account type %d', (code) => {
    expect(listed(entry(code, 'HKSAL', 'HKKAZ'))).toBe(true);
    expect(listed(entry(code))).toBe(true);
  });

  test.each([0, 20, 29, 30, 50, 90, 99, 1.5, 10.5, Number.NaN])('rejects the account type %d', (code) => {
    expect(listed(entry(code, 'HKSAL', 'HKKAZ', 'HKCAZ'))).toBe(false);
  });

  test.each([
    { code: 10, orders: ['HKKAZ'] },
    { code: 10, orders: ['HKCAZ'] },
    { code: 19, orders: ['HKKAZ', 'HKCAZ'] },
  ])('accepts the savings account type $code when the account lists HKSAL and $orders', ({ code, orders }) => {
    expect(listed(entry(code, 'HKSAL', ...orders))).toBe(true);
  });

  test.each([
    { code: 10, orders: [] },
    { code: 10, orders: ['HKSAL'] },
    { code: 19, orders: ['HKKAZ', 'HKCAZ'] },
    { code: 19, orders: ['HKSAL', 'HKSPA'] },
  ])('rejects the savings account type $code when the account lists only $orders', ({ code, orders }) => {
    expect(listed(entry(code, ...orders))).toBe(false);
  });

  test.each([{ orders: ['HKKAZ'] }, { orders: ['HKCAZ'] }, { orders: ['HKKAZ', 'HKCAZ'] }])(
    'accepts a missing type when the account lists HKSAL and %o',
    ({ orders }) => {
      expect(listed(entry(undefined, 'HKSAL', ...orders))).toBe(true);
    },
  );

  test.each([{ orders: [] }, { orders: ['HKSAL'] }, { orders: ['HKKAZ', 'HKCAZ'] }, { orders: ['HKSAL', 'HKSPA'] }])(
    'rejects a missing type when the account lists only %o',
    ({ orders }) => {
      expect(listed(entry(undefined, ...orders))).toBe(false);
    },
  );

  test.each([{ code: '1' }, { code: null }, { code: true }, { code: [1] }, { code: { code: 1 } }])(
    'rejects an account type code of the wrong kind: %o',
    ({ code }) => {
      const candidate = entry(1, 'HKSAL', 'HKKAZ');
      Reflect.set(candidate, 'accountTypeCode', code);
      expect(listed(candidate)).toBe(false);
    },
  );

  const unpatched = (account: BankAccount) => {
    Reflect.deleteProperty(account, 'accountTypeCode');
    expect(Object.hasOwn(account, 'accountTypeCode')).toBe(false);
    return account;
  };

  test.each([
    { name: 'savings', code: 10 },
    { name: 'other', code: 90 },
    { name: 'unstated', code: undefined },
  ])('rejects an account without the type code property by its $name type label', ({ code }) => {
    expect(listed(unpatched(entry(code, 'HKSAL', 'HKKAZ', 'HKCAZ')))).toBe(false);
  });

  test('accepts a checking account without the type code property by its type label', () => {
    expect(listed(unpatched(entry(1, 'HKSAL', 'HKKAZ')))).toBe(true);
  });

  test('applies the permission rule only to an own type code property that is undefined', () => {
    const stated = entry(undefined, 'HKSAL', 'HKKAZ');
    expect(Object.hasOwn(stated, 'accountTypeCode')).toBe(true);
    expect(listed(stated)).toBe(true);
    expect(listed(unpatched(entry(undefined, 'HKSAL', 'HKKAZ')))).toBe(false);
  });

  test('keeps the IBAN, currency and identity checks for a missing type', () => {
    const permitted = entry(undefined, 'HKSAL', 'HKKAZ');
    expect(listed({ ...permitted, iban: 'DE43500105170000000041' })).toBe(false);
    expect(listed({ ...permitted, currency: 'USD' })).toBe(false);
    expect(listed({ ...permitted, bank: { bankId: '12345678', country: 280 } })).toBe(false);
    expect(listed({ ...permitted, accountNumber: '0000000041' })).toBe(false);
  });
});

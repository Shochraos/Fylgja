import { expect, test } from 'bun:test';
import { accountChangeInput, batchInput, entryInput, newAccountInput } from '../../src/http/manual-body';

const bankId = '00000000-0000-4000-8000-000000000001';
const accountId = '00000000-0000-4000-8000-000000000002';
const today = '2026-12-04';

test('a new account takes its bank, name, kind and currency', () => {
  expect(newAccountInput({ bankId, displayName: ' Cash box ', kind: 'cash', currency: 'EUR' })).toEqual({
    input: { bankId, displayName: 'Cash box', kind: 'cash', currency: 'EUR' },
  });
  expect(newAccountInput({ displayName: 'Card', kind: 'creditCard', currency: 'USD' })).toEqual({
    input: { bankId: null, displayName: 'Card', kind: 'creditCard', currency: 'USD' },
  });
  expect(newAccountInput({ bankId: null, displayName: 'Card', kind: 'creditCard', currency: 'USD' })).toEqual({
    input: { bankId: null, displayName: 'Card', kind: 'creditCard', currency: 'USD' },
  });
});

test('a new account answers the reason of its first invalid field', () => {
  const valid = { displayName: 'Depot', kind: 'securities', currency: 'EUR' };
  expect(newAccountInput({ ...valid, displayName: '' })).toEqual({ reason: 'displayNameInvalid' });
  expect(newAccountInput({ ...valid, displayName: undefined })).toEqual({ reason: 'displayNameInvalid' });
  expect(newAccountInput({ ...valid, kind: undefined })).toEqual({ reason: 'kindInvalid' });
  expect(newAccountInput({ ...valid, kind: 'other' })).toEqual({ reason: 'kindInvalid' });
  expect(newAccountInput({ ...valid, currency: 'eur' })).toEqual({ reason: 'currencyInvalid' });
  expect(newAccountInput({ ...valid, currency: undefined })).toEqual({ reason: 'currencyInvalid' });
  expect(newAccountInput({ displayName: '', kind: 'other', currency: 'eur' })).toEqual({ reason: 'displayNameInvalid' });
});

test('an account change keeps only the fields it names', () => {
  expect(accountChangeInput({})).toEqual({ change: {} });
  expect(accountChangeInput({ displayName: 'Savings' })).toEqual({ change: { displayName: 'Savings' } });
  expect(accountChangeInput({ kind: 'savings' })).toEqual({ change: { kind: 'savings' } });
  expect(accountChangeInput({ displayName: 'Savings', kind: 'savings' })).toEqual({
    change: { displayName: 'Savings', kind: 'savings' },
  });
  expect(accountChangeInput({ displayName: '' })).toEqual({ reason: 'displayNameInvalid' });
  expect(accountChangeInput({ kind: 'depot' })).toEqual({ reason: 'kindInvalid' });
  expect(accountChangeInput({ kind: null })).toEqual({ reason: 'kindInvalid' });
});

test('an entry takes its amount and an optional paid-in amount', () => {
  expect(entryInput({ amountMinor: '-12345' }, today)).toEqual({ entry: { day: today, amountMinor: -12345n, paidInMinor: null } });
  expect(entryInput({ amountMinor: '5', paidInMinor: null }, today)).toEqual({ entry: { day: today, amountMinor: 5n, paidInMinor: null } });
  expect(entryInput({ amountMinor: '5', paidInMinor: '0' }, today)).toEqual({ entry: { day: today, amountMinor: 5n, paidInMinor: 0n } });
});

test('an entry refuses amounts that are no canonical decimal strings', () => {
  for (const amountMinor of [undefined, null, 12345, '-0', '01', '+1', '1.5', ' 1', `${10n ** 15n + 1n}`])
    expect(entryInput({ amountMinor }, today)).toEqual({ reason: 'amountInvalid' });
  for (const paidInMinor of [-1, '-1', '1.0', 7])
    expect(entryInput({ amountMinor: '1', paidInMinor }, today)).toEqual({ reason: 'amountInvalid' });
});

test('a batch checks its day against today and every amount', () => {
  const entries = [{ accountId, amountMinor: '100', paidInMinor: '50' }];
  expect(batchInput({ day: today, entries }, today)).toEqual({
    day: today,
    entries: [{ accountId, amountMinor: 100n, paidInMinor: 50n }],
  });
  for (const day of [undefined, '2026-12-05', '1899-12-31', '2026-02-30', 20261204])
    expect(batchInput({ day, entries }, today)).toEqual({ reason: 'dayInvalid' });
  expect(batchInput({ day: today, entries: [...entries, { accountId: bankId, amountMinor: 1 }] }, today)).toEqual({
    reason: 'amountInvalid',
  });
  expect(batchInput({ day: '2026-12-05', entries: [{ accountId, amountMinor: 1 }] }, today)).toEqual({ reason: 'dayInvalid' });
});

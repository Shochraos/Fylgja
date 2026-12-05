import { expect, test } from 'bun:test';
import { failureReason } from '../src/banking/fints/checks';
import { fakeExtraAccounts, fakeIng } from '../src/banking/fints/fake-ing-bank';
import { type IngLoginProfile, isValidIngAccount, isValidIngSettings, validateLoginProfile } from '../src/banking/fints/ing-profile';

const giro = { accountKey: fakeIng.accountKey, iban: fakeIng.iban };
const profile: IngLoginProfile = {
  productId: fakeIng.productId,
  userId: fakeIng.userId,
  pin: fakeIng.pin,
  accounts: [giro, fakeExtraAccounts.listed],
};
const ingIban = (number: number) => {
  const bban = `50010517${String(number).padStart(10, '0')}`;
  return `DE${String(98n - (BigInt(`${bban}131400`) % 97n)).padStart(2, '0')}${bban}`;
};
const reasonOf = (candidate: IngLoginProfile) => {
  try {
    validateLoginProfile(candidate);
    return 'accepted';
  } catch (error) {
    return failureReason(error);
  }
};

test.each([
  ['two accounts', profile],
  ['no accounts', { ...profile, accounts: [] }],
  [
    'ten accounts',
    { ...profile, accounts: Array.from({ length: 10 }, (_, index) => ({ accountKey: `fixture-${index}`, iban: ingIban(index + 1) })) },
  ],
] as const)('accepts %s', (_name, candidate) => {
  expect(reasonOf(candidate)).toBe('accepted');
});

test.each([
  ['an invalid IBAN in a later entry', { ...profile, accounts: [giro, { ...fakeExtraAccounts.listed, iban: 'DE00500105170000000043' }] }],
  ['a key over 256 characters', { ...profile, accounts: [giro, { ...fakeExtraAccounts.listed, accountKey: 'k'.repeat(257) }] }],
  ['a blank key', { ...profile, accounts: [{ ...giro, accountKey: '   ' }] }],
  ['a repeated key', { ...profile, accounts: [giro, { ...fakeExtraAccounts.listed, accountKey: giro.accountKey }] }],
  ['a repeated IBAN', { ...profile, accounts: [giro, { ...fakeExtraAccounts.listed, iban: giro.iban }] }],
  [
    'eleven accounts',
    { ...profile, accounts: Array.from({ length: 11 }, (_, index) => ({ accountKey: `fixture-${index}`, iban: ingIban(index + 1) })) },
  ],
  ['a product ID with a space', { ...profile, productId: 'SYNTHETIC PRODUCT' }],
  ['an empty user', { ...profile, userId: '' }],
  ['a blank PIN', { ...profile, pin: '   ' }],
  ['a PIN with a control character', { ...profile, pin: 'pin\n' }],
] as const)('refuses %s', (_name, candidate) => {
  expect(reasonOf(candidate)).toBe('invalidProfile');
});

test('isValidIngSettings checks key, ING IBAN with check digits and product ID', () => {
  expect(isValidIngSettings({ ...giro, productId: fakeIng.productId })).toBe(true);
  expect(isValidIngSettings({ ...giro, iban: 'DE57500105170000000043', productId: fakeIng.productId })).toBe(false);
  expect(isValidIngSettings({ ...giro, iban: 'DE89370400440532013000', productId: fakeIng.productId })).toBe(false);
  expect(isValidIngSettings({ ...giro, productId: 'bad!' })).toBe(false);
});

test('isValidIngAccount checks key and ING IBAN with check digits without a product ID', () => {
  expect(isValidIngAccount(giro)).toBe(true);
  expect(isValidIngAccount({ ...giro, iban: 'DE57500105170000000043' })).toBe(false);
  expect(isValidIngAccount({ ...giro, iban: 'DE89370400440532013000' })).toBe(false);
  expect(isValidIngAccount({ ...giro, accountKey: ' ' })).toBe(false);
  expect(isValidIngAccount({ ...giro, accountKey: 'k'.repeat(257) })).toBe(false);
});

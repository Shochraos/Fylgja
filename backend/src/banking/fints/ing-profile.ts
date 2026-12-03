import { isUnknownArray, requireValid } from './checks';

export interface IngAccount {
  readonly accountKey: string;
  readonly iban: string;
}

export interface IngLoginProfile {
  readonly productId: string;
  readonly userId: string;
  readonly pin: string;
  readonly accounts: readonly IngAccount[];
}

const maxAccounts = 10;

export function isValidIngSettings({ accountKey, iban, productId }: { accountKey: string; iban: string; productId: string }): boolean {
  return (
    typeof accountKey === 'string' &&
    accountKey.trim().length > 0 &&
    accountKey.length <= 256 &&
    typeof iban === 'string' &&
    /^DE\d{2}50010517\d{10}$/.test(iban) &&
    BigInt(`${iban.slice(4)}1314${iban.slice(2, 4)}`) % 97n === 1n &&
    typeof productId === 'string' &&
    /^[A-Za-z0-9_-]{1,25}$/.test(productId)
  );
}

function isValidCredential(value: unknown, maxLength: number): boolean {
  return typeof value === 'string' && new RegExp(`^[\\x20-\\x7e\\xa0-\\xff]{1,${maxLength}}$`).test(value) && value.trim().length > 0;
}

export function validateLoginProfile({ productId, userId, pin, accounts }: IngLoginProfile) {
  requireValid(typeof productId === 'string' && /^[A-Za-z0-9_-]{1,25}$/.test(productId), 'invalidProfile');
  requireValid(isUnknownArray(accounts) && accounts.length <= maxAccounts, 'invalidProfile');
  for (const { accountKey, iban } of accounts) requireValid(isValidIngSettings({ accountKey, iban, productId }), 'invalidProfile');
  requireValid(new Set(accounts.map((account) => account.accountKey)).size === accounts.length, 'invalidProfile');
  requireValid(new Set(accounts.map((account) => account.iban)).size === accounts.length, 'invalidProfile');
  requireValid(isValidCredential(userId, 30), 'invalidProfile');
  requireValid(isValidCredential(pin, 128), 'invalidProfile');
}

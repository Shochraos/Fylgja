import { isValidCredential } from '../bank-credentials';
import { maxAccountsPerLogin, maxDepotsPerLogin } from '../login-limits';
import { isUnknownArray, requireValid } from './checks';

export interface IngAccount {
  readonly accountKey: string;
  readonly iban: string;
}

export interface IngDepot {
  readonly depotKey: string;
  readonly depotNumber: string;
}

export interface IngLoginProfile {
  readonly productId: string;
  readonly userId: string;
  readonly pin: string;
  readonly accounts: readonly IngAccount[];
  readonly depots?: readonly IngDepot[];
}

const productIdPattern = /^[A-Za-z0-9_-]{1,25}$/;

export function isValidProductId(productId: unknown): productId is string {
  return typeof productId === 'string' && productIdPattern.test(productId);
}

function isValidKey(key: unknown): key is string {
  return typeof key === 'string' && key.trim().length > 0 && key.length <= 256;
}

export function isValidIngAccount({ accountKey, iban }: IngAccount): boolean {
  return (
    isValidKey(accountKey) &&
    typeof iban === 'string' &&
    /^DE\d{2}50010517\d{10}$/.test(iban) &&
    BigInt(`${iban.slice(4)}1314${iban.slice(2, 4)}`) % 97n === 1n
  );
}

export function isValidIngSettings({ accountKey, iban, productId }: { accountKey: string; iban: string; productId: string }): boolean {
  return isValidIngAccount({ accountKey, iban }) && isValidProductId(productId);
}

function validateDepots(depots: readonly IngDepot[] | undefined, accounts: readonly IngAccount[]) {
  if (depots === undefined) return;
  requireValid(isUnknownArray(depots) && depots.length <= maxDepotsPerLogin, 'invalidProfile');
  for (const { depotKey, depotNumber } of depots) {
    requireValid(isValidKey(depotKey) && typeof depotNumber === 'string' && /^\d{1,10}$/.test(depotNumber), 'invalidProfile');
  }
  const keys = new Set(depots.map((depot) => depot.depotKey));
  requireValid(keys.size === depots.length, 'invalidProfile');
  requireValid(new Set(depots.map((depot) => depot.depotNumber.padStart(10, '0'))).size === depots.length, 'invalidProfile');
  requireValid(!accounts.some((account) => keys.has(account.accountKey)), 'invalidProfile');
}

export function validateLoginProfile({ productId, userId, pin, accounts, depots }: IngLoginProfile) {
  requireValid(isValidProductId(productId), 'invalidProfile');
  requireValid(isUnknownArray(accounts) && accounts.length <= maxAccountsPerLogin, 'invalidProfile');
  for (const { accountKey, iban } of accounts) requireValid(isValidIngSettings({ accountKey, iban, productId }), 'invalidProfile');
  requireValid(new Set(accounts.map((account) => account.accountKey)).size === accounts.length, 'invalidProfile');
  requireValid(new Set(accounts.map((account) => account.iban)).size === accounts.length, 'invalidProfile');
  validateDepots(depots, accounts);
  requireValid(isValidCredential(userId, 30), 'invalidProfile');
  requireValid(isValidCredential(pin, 128), 'invalidProfile');
}

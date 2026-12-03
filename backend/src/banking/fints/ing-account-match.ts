import type { BankAccount, FinTSConfig, Segment } from 'lib-fints';
import { AccountType } from 'lib-fints';
import { isRecord, isUnknownArray, requireValid, ValidationError } from './checks';
import type { StatementOrder } from './ing-statements';
import { type SdkCall, untracked } from './library-calls';
import type { FailureReason } from './types';

export const ingBankCode = '50010517';
export const ingCountry = 280;
export const ingCurrency = 'EUR';

export type SelectedAccount = Readonly<{ iban: string; accountNumber: string; subAccountId: string | undefined }>;

export interface AccountSummary {
  readonly kind: 'account';
  readonly type: `${AccountType}` | 'absent';
  readonly typeRule: 'ok' | 'unsupported';
  readonly iban: 'ok' | 'mismatch' | 'absent';
  readonly currency: 'EUR' | 'other' | 'absent';
  readonly bank: 'ok' | 'mismatch' | 'absent';
  readonly national: 'ok' | 'mismatch';
  readonly orders: 'ok' | 'missing';
}

const accountTypes: readonly unknown[] = Object.values(AccountType);
const isAccountType = (value: unknown): value is `${AccountType}` => accountTypes.includes(value);

export function sameAccountNumber(a: unknown, b: string): a is string {
  return typeof a === 'string' && /^\d{1,10}$/.test(a) && /^\d{1,10}$/.test(b) && a.padStart(10, '0') === b.padStart(10, '0');
}

export function matchesNational(identity: unknown, account: SelectedAccount): boolean {
  return (
    isRecord(identity) &&
    sameAccountNumber(identity.accountNumber, account.accountNumber) &&
    (identity.subAccountId ?? '') === (account.subAccountId ?? '')
  );
}

export function matchesBank(bank: unknown): boolean {
  return isRecord(bank) && bank.bankId === ingBankCode && bank.country === ingCountry;
}

export function matchesIdentity(identity: unknown, account: SelectedAccount): boolean {
  if (!isRecord(identity) || (identity.iban && identity.iban !== account.iban)) return false;
  const { accountNumber, bank, subAccountId } = identity;
  if (accountNumber !== undefined || bank !== undefined || subAccountId !== undefined) {
    return matchesNational(identity, account) && matchesBank(bank);
  }
  return identity.iban === account.iban;
}

export function matchesStatementIdentity(identity: string, account: SelectedAccount, order: StatementOrder): boolean {
  if (identity === account.iban) return true;
  if (order !== 'HKKAZ' || account.subAccountId) return false;
  const national = identity.match(/^(\d{8})\/(\d{1,10})$/);
  return national?.[1] === ingBankCode && sameAccountNumber(national[2], account.accountNumber);
}

export function listsOwnOrder(candidate: unknown, id: string): boolean {
  if (!isRecord(candidate) || !isUnknownArray(candidate.allowedTransactions)) return false;
  return candidate.allowedTransactions.some((transaction) => isRecord(transaction) && transaction.transId === id);
}

function matchesIban(iban: unknown, account: SelectedAccount): boolean {
  return iban === account.iban;
}

function isCodeBetween(code: unknown, min: number, max: number): boolean {
  return typeof code === 'number' && Number.isInteger(code) && code >= min && code <= max;
}

function listsReadOrders(config: FinTSConfig, candidate: Record<string, unknown>, sdk: SdkCall): boolean {
  const listed = config.bankingInformation.upd?.bankAccounts.find((entry) => entry === candidate);
  const permits = (id: string) => !!listed && sdk(() => config.isAccountTransactionSupported(listed, id));
  return permits('HKSAL') && (permits('HKKAZ') || permits('HKCAZ'));
}

function accountTypeSource(candidate: Record<string, unknown>): 'label' | 'unstated' | 'code' {
  if (!Object.hasOwn(candidate, 'accountTypeCode')) return 'label';
  return candidate.accountTypeCode === undefined ? 'unstated' : 'code';
}

export function accountTypeLabel(candidate: Record<string, unknown>): `${AccountType}` | 'absent' {
  const { accountType } = candidate;
  return accountTypeSource(candidate) !== 'unstated' && isAccountType(accountType) ? accountType : 'absent';
}

export function currencyLabel(currency: unknown): 'EUR' | 'other' | 'absent' {
  return currency === undefined ? 'absent' : currency === ingCurrency ? ingCurrency : 'other';
}

function hasSupportedAccountCode(config: FinTSConfig, candidate: Record<string, unknown>, sdk: SdkCall): boolean {
  const code = candidate.accountTypeCode;
  if (isCodeBetween(code, 1, 9)) return true;
  return isCodeBetween(code, 10, 19) && listsReadOrders(config, candidate, sdk);
}

function hasSupportedAccountType(config: FinTSConfig, candidate: Record<string, unknown>, sdk: SdkCall): boolean {
  switch (accountTypeSource(candidate)) {
    case 'label':
      return candidate.accountType === AccountType.CheckingAccount;
    case 'unstated':
      return listsReadOrders(config, candidate, sdk);
    case 'code':
      return hasSupportedAccountCode(config, candidate, sdk);
  }
}

export function matchesSupportedAccount(
  candidate: unknown,
  account: SelectedAccount,
  config: FinTSConfig,
  sdk: SdkCall = untracked,
): boolean {
  return (
    isRecord(candidate) &&
    matchesIban(candidate.iban, account) &&
    candidate.currency === ingCurrency &&
    matchesIdentity(candidate, account) &&
    hasSupportedAccountType(config, candidate, sdk)
  );
}

export function summarizeAccount(
  candidate: unknown,
  account: SelectedAccount,
  config: FinTSConfig,
  sdk: SdkCall = untracked,
): AccountSummary {
  const fields: Record<string, unknown> = isRecord(candidate) ? candidate : {};
  const { iban, currency, bank } = fields;
  return Object.freeze({
    kind: 'account',
    type: accountTypeLabel(fields),
    typeRule: hasSupportedAccountType(config, fields, sdk) ? 'ok' : 'unsupported',
    iban: iban === undefined ? 'absent' : matchesIban(iban, account) ? 'ok' : 'mismatch',
    currency: currencyLabel(currency),
    bank: bank === undefined ? 'absent' : matchesBank(bank) ? 'ok' : 'mismatch',
    national: matchesNational(candidate, account) ? 'ok' : 'mismatch',
    orders: isRecord(candidate) && listsReadOrders(config, candidate, sdk) ? 'ok' : 'missing',
  });
}

export type AccountSelection =
  | { readonly kind: 'selected'; readonly entry: BankAccount; readonly account: SelectedAccount }
  | { readonly kind: 'refused'; readonly reason: Extract<FailureReason, 'accountNotFound' | 'replyMalformed'> };

export function selectByIban(entries: unknown, iban: string): AccountSelection {
  if (!isUnknownArray(entries)) return { kind: 'refused', reason: 'accountNotFound' };
  const matches = entries.filter((candidate): candidate is BankAccount => isRecord(candidate) && candidate.iban === iban);
  const entry = matches[0];
  if (matches.length !== 1 || !entry || !sameAccountNumber(entry.accountNumber, iban.slice(-10))) {
    return { kind: 'refused', reason: 'accountNotFound' };
  }
  const subAccountId: unknown = entry.subAccountId;
  if (subAccountId !== undefined && typeof subAccountId !== 'string') return { kind: 'refused', reason: 'replyMalformed' };
  const account: SelectedAccount = { iban, accountNumber: entry.accountNumber, subAccountId };
  if (entries.filter((candidate) => matchesNational(candidate, account)).length !== 1) {
    return { kind: 'refused', reason: 'accountNotFound' };
  }
  return { kind: 'selected', entry, account };
}

export function verifySepaRows(reply: Segment, config: FinTSConfig, account: SelectedAccount, sdk: SdkCall) {
  const fields: unknown = reply;
  requireValid(isRecord(fields), 'replyMalformed');
  const { sepaAccounts } = fields;
  if (sepaAccounts === undefined) return;
  requireValid(isUnknownArray(sepaAccounts), 'replyMalformed');
  for (const sepa of sepaAccounts) {
    requireValid(isRecord(sepa), 'replyMalformed');
    const { accountNumber, subAccountId } = sepa;
    requireValid(typeof accountNumber === 'string', 'replyMalformed');
    requireValid(subAccountId === undefined || typeof subAccountId === 'string', 'replyMalformed');
    const resolved = sdk(() => config.matchBankAccount({ accountNumber, ...(subAccountId === undefined ? {} : { subAccountId }) }));
    if (sepa.iban === account.iban || (resolved && matchesNational(resolved, account))) {
      requireValid(sepa.isSepaAccount === true && sepa.iban === account.iban && matchesIdentity(sepa, account), 'accountNotFound');
    }
  }
}

export type ReadableCheck =
  | { readonly kind: 'selected'; readonly entry: BankAccount; readonly account: SelectedAccount }
  | { readonly kind: 'refused'; readonly reason: FailureReason; readonly entry?: BankAccount; readonly account?: SelectedAccount };

export function checkReadableEntry(
  entries: unknown,
  iban: string,
  config: FinTSConfig,
  discoveries: readonly Segment[],
  sdk: SdkCall,
): ReadableCheck {
  const selection = selectByIban(entries, iban);
  if (selection.kind === 'refused') return selection;
  const { entry, account } = selection;
  if (!matchesSupportedAccount(entry, account, config, sdk)) return { kind: 'refused', reason: 'accountNotSupported', entry, account };
  try {
    for (const reply of discoveries) verifySepaRows(reply, config, account, sdk);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    return { kind: 'refused', reason: error.reason, entry, account };
  }
  return selection;
}

export function isReadableEntry(entry: unknown, config: FinTSConfig, discoveries: readonly Segment[], sdk: SdkCall = untracked): boolean {
  if (!isRecord(entry) || typeof entry.iban !== 'string') return false;
  try {
    const check = checkReadableEntry(config.bankingInformation.upd?.bankAccounts, entry.iban, config, discoveries, sdk);
    return check.kind === 'selected' && check.entry === entry;
  } catch {
    return false;
  }
}

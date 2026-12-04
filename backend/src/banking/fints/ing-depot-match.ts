import type { BankAccount, FinTSConfig } from 'lib-fints';
import { AccountType } from 'lib-fints';
import { isRecord, isUnknownArray } from './checks';
import { ingCurrency, listsOwnOrder, matchesBank, sameAccountNumber } from './ing-account-match';
import type { SdkCall } from './library-calls';
import type { FailureReason } from './types';

export type SelectedDepot = Readonly<{ accountNumber: string }>;

export type DepotSelection =
  | { readonly kind: 'selected'; readonly entry: BankAccount; readonly depot: SelectedDepot }
  | { readonly kind: 'refused'; readonly reason: Extract<FailureReason, 'accountNotFound' | 'accountNotSupported' | 'replyMalformed'> };

const depotOrder = 'HKWPD';

function refused(reason: Extract<DepotSelection, { kind: 'refused' }>['reason']): DepotSelection {
  return { kind: 'refused', reason };
}

function isDepotType(entry: Record<string, unknown>): boolean {
  if (!Object.hasOwn(entry, 'accountTypeCode')) return entry.accountType === AccountType.SecuritiesAccount;
  const code = entry.accountTypeCode;
  return code === undefined || (typeof code === 'number' && Number.isInteger(code) && code >= 30 && code <= 39);
}

function isSupportedDepot(entry: BankAccount, config: FinTSConfig, sdk: SdkCall): boolean {
  const fields: unknown = entry;
  return (
    isRecord(fields) &&
    listsOwnOrder(entry, depotOrder) &&
    sdk(() => config.isAccountTransactionSupported(entry, depotOrder)) &&
    isDepotType(fields) &&
    (fields.currency === undefined || fields.currency === ingCurrency)
  );
}

export function namesDepot(candidate: unknown, depotNumber: string): boolean {
  return (
    isRecord(candidate) &&
    sameAccountNumber(candidate.accountNumber, depotNumber) &&
    candidate.subAccountId === undefined &&
    matchesBank(candidate.bank)
  );
}

function numbered(entries: readonly unknown[], depotNumber: string): BankAccount[] {
  return entries.filter(
    (candidate): candidate is BankAccount => isRecord(candidate) && sameAccountNumber(candidate.accountNumber, depotNumber),
  );
}

export function identifiedDepot(entries: unknown, depotNumber: string): unknown {
  if (!isUnknownArray(entries)) return undefined;
  const matches = numbered(entries, depotNumber);
  const entry = matches[0];
  return matches.length === 1 && namesDepot(entry, depotNumber) ? entry : undefined;
}

export function selectDepot(entries: unknown, depotNumber: string, config: FinTSConfig, sdk: SdkCall): DepotSelection {
  if (!isUnknownArray(entries)) return refused('accountNotFound');
  const matches = numbered(entries, depotNumber);
  const entry = matches[0];
  if (matches.length !== 1 || !entry) return refused('accountNotFound');
  const subAccountId: unknown = entry.subAccountId;
  if (subAccountId !== undefined && typeof subAccountId !== 'string') return refused('replyMalformed');
  if (!namesDepot(entry, depotNumber)) return refused('accountNotFound');
  if (!isSupportedDepot(entry, config, sdk)) return refused('accountNotSupported');
  return { kind: 'selected', entry, depot: Object.freeze({ accountNumber: entry.accountNumber }) };
}

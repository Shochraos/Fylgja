import type { BankAccount, FinTSConfig } from 'lib-fints';
import { earliestLookbackDay } from '../lookback-limit';
import { isRecord, isUnknownArray, requireValid } from './checks';
import { ingBankCode, ingCountry } from './ing-account-match';
import type { StatementOrder } from './ing-statements';
import { ingCamtFormat } from './ing-statements';
import type { SdkCall } from './library-calls';

export function checkedBankParameters(config: FinTSConfig) {
  const { bpd } = config.bankingInformation;
  requireValid(bpd && bpd.bankId === ingBankCode && bpd.countryCode === ingCountry, 'replyMalformed');
  requireValid(isUnknownArray(bpd.supportedHbciVersions) && bpd.supportedHbciVersions.includes(300), 'replyMalformed');
  return bpd;
}

function undiscoveredEntries(config: FinTSConfig, sdk: SdkCall): readonly Record<string, unknown>[] | undefined {
  const accounts: unknown = config.bankingInformation.upd?.bankAccounts;
  if (!isUnknownArray(accounts) || !sdk(() => config.isTransactionSupported('HKSPA'))) return;
  return accounts.filter(isRecord);
}

function lacksSepaDetails(candidate: Record<string, unknown>): boolean {
  return !candidate.iban && candidate.isSepaAccount === undefined;
}

export function awaitsSepaDiscovery(config: FinTSConfig, ibans: readonly string[], sdk: SdkCall): boolean {
  const listed = undiscoveredEntries(config, sdk);
  if (!listed) return false;
  return ibans.some((iban) => !listed.some((candidate) => candidate.iban === iban)) && listed.some(lacksSepaDetails);
}

export function bankPermission(config: FinTSConfig, id: string, sdk: SdkCall, account?: BankAccount) {
  const transactions = config.bankingInformation.bpd?.allowedTransactions;
  if (!isUnknownArray(transactions)) return;
  const matches = transactions.filter((transaction) => isRecord(transaction) && transaction.transId === id);
  const transaction = matches[0];
  if (matches.length !== 1 || !transaction || typeof transaction.tanRequired !== 'boolean') return;
  if (account && !sdk(() => config.isAccountTransactionSupported(account, id))) return;
  if (!sdk(() => config.getMaxSupportedTransactionVersion(id))) return;
  return transaction;
}

export function listingAwaitsSepaDiscovery(config: FinTSConfig, sdk: SdkCall): boolean {
  const listed = undiscoveredEntries(config, sdk);
  if (!listed?.some(lacksSepaDetails)) return false;
  const permission = bankPermission(config, 'HKSPA', sdk);
  return !!permission && !permission.tanRequired;
}

export function availableReadOrders(config: FinTSConfig, account: BankAccount, sdk: SdkCall) {
  const transactions = config.bankingInformation.bpd?.allowedTransactions;
  requireValid(isUnknownArray(transactions), 'ordersUnavailable');
  const permission = (id: string) => bankPermission(config, id, sdk, account);
  const balance = permission('HKSAL');
  const camt = permission('HKCAZ');
  const mt940 = permission('HKKAZ');
  const params: unknown = camt?.params;
  const camtFormats = isRecord(params) ? params.supportedCamtFormats : undefined;
  const camtSupported = camt && isUnknownArray(camtFormats) && camtFormats.includes(ingCamtFormat);
  const useCamt = camtSupported && (!camt.tanRequired || !mt940);
  const selected = useCamt ? camt : mt940;
  requireValid(balance && selected, 'ordersUnavailable');
  const limits: unknown = selected.params;
  const maxDays = isRecord(limits) ? limits.maxDays : undefined;
  requireValid(typeof maxDays === 'number' && Number.isInteger(maxDays) && maxDays > 0, 'ordersUnavailable');
  const statementOrder: StatementOrder = useCamt ? 'HKCAZ' : 'HKKAZ';
  return { statementOrder, maxDays, tanRequired: balance.tanRequired || selected.tanRequired };
}

export function getReadOrders(config: FinTSConfig, account: BankAccount, today: string, from: string, sdk: SdkCall) {
  const { statementOrder, maxDays, tanRequired } = availableReadOrders(config, account, sdk);
  requireValid(from >= earliestLookbackDay(today, Math.min(maxDays, 90)), 'lookbackExceeded');
  return { statementOrder, tanRequired };
}

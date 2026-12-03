import type { AccountType, FinTSConfig } from 'lib-fints';
import { isRecord, isUnknownArray } from './checks';
import { accountTypeLabel, currencyLabel, listsOwnOrder, matchesSupportedAccount } from './ing-account-match';
import type { SdkCall } from './library-calls';

export interface AccountLabels {
  readonly position: number;
  readonly type: `${AccountType}` | 'absent';
  readonly currency: 'EUR' | 'other' | 'absent';
  readonly iban: 'listed' | 'sepa' | 'absent';
  readonly statements: boolean;
  readonly balance: boolean;
  readonly depot: boolean;
  readonly supported: boolean;
  readonly configured: string | undefined;
}

export interface ConfiguredIban {
  readonly accountKey: string;
  readonly iban: string;
}

export type ListedIbans = ReadonlyMap<string, unknown>;

function entryKey(entry: Record<string, unknown>): string {
  const bank = isRecord(entry.bank) ? entry.bank : {};
  return JSON.stringify([entry.accountNumber, entry.subAccountId ?? '', bank.bankId, bank.country]);
}

function userEntries(config: FinTSConfig): readonly unknown[] {
  const accounts: unknown = config.bankingInformation.upd?.bankAccounts;
  return isUnknownArray(accounts) ? accounts : [];
}

export function ibansBeforeDiscovery(config: FinTSConfig): ListedIbans {
  const listed = new Map<string, unknown>();
  for (const entry of userEntries(config)) {
    if (isRecord(entry) && typeof entry.iban === 'string' && entry.iban) listed.set(entryKey(entry), entry.iban);
  }
  return listed;
}

function ibanLabel(entry: Record<string, unknown>, listed: ListedIbans): AccountLabels['iban'] {
  if (typeof entry.iban !== 'string' || !entry.iban) return 'absent';
  return listed.get(entryKey(entry)) === entry.iban ? 'listed' : 'sepa';
}

function isSupported(entry: Record<string, unknown>, config: FinTSConfig, sdk: SdkCall): boolean {
  const { iban, accountNumber, subAccountId } = entry;
  if (typeof iban !== 'string' || typeof accountNumber !== 'string') return false;
  if (subAccountId !== undefined && typeof subAccountId !== 'string') return false;
  return matchesSupportedAccount(entry, { iban, accountNumber, subAccountId }, config, sdk);
}

function labelEntry(
  entry: unknown,
  position: number,
  config: FinTSConfig,
  configured: readonly ConfiguredIban[],
  listed: ListedIbans,
  sdk: SdkCall,
): AccountLabels {
  const fields: Record<string, unknown> = isRecord(entry) ? entry : {};
  const iban = fields.iban;
  return Object.freeze({
    position,
    type: accountTypeLabel(fields),
    currency: currencyLabel(fields.currency),
    iban: ibanLabel(fields, listed),
    statements: listsOwnOrder(fields, 'HKKAZ') || listsOwnOrder(fields, 'HKCAZ'),
    balance: listsOwnOrder(fields, 'HKSAL'),
    depot: listsOwnOrder(fields, 'HKWPD'),
    supported: isSupported(fields, config, sdk),
    configured: typeof iban === 'string' && iban ? configured.find((account) => account.iban === iban)?.accountKey : undefined,
  });
}

export function labelAccounts(
  config: FinTSConfig,
  configured: readonly ConfiguredIban[],
  listed: ListedIbans,
  sdk: SdkCall,
): readonly AccountLabels[] {
  return Object.freeze(userEntries(config).map((entry, index) => labelEntry(entry, index + 1, config, configured, listed, sdk)));
}

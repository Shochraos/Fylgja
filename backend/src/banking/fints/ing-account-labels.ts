import type { AccountType, FinTSConfig, Segment } from 'lib-fints';
import { isRecord, isUnknownArray } from './checks';
import { accountTypeLabel, currencyLabel, isReadableEntry, listsOwnOrder } from './ing-account-match';
import { identifiedDepot } from './ing-depot-match';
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

export interface ConfiguredDepot {
  readonly depotKey: string;
  readonly depotNumber: string;
}

export interface ConfiguredNames {
  readonly accounts: readonly ConfiguredIban[];
  readonly depots: readonly ConfiguredDepot[];
}

export type ListedIbans = ReadonlyMap<string, unknown>;

function entryKey(entry: Record<string, unknown>): string {
  const bank = isRecord(entry.bank) ? entry.bank : {};
  return JSON.stringify([entry.accountNumber, entry.subAccountId ?? '', bank.bankId, bank.country]);
}

export function userEntries(config: FinTSConfig): readonly unknown[] {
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

function configuredName(entry: unknown, entries: readonly unknown[], configured: ConfiguredNames): string | undefined {
  const iban = isRecord(entry) ? entry.iban : undefined;
  if (typeof iban === 'string' && iban) {
    const account = configured.accounts.find((candidate) => candidate.iban === iban);
    if (account) return account.accountKey;
  }
  return configured.depots.find((depot) => identifiedDepot(entries, depot.depotNumber) === entry)?.depotKey;
}

export interface EntryLabeling {
  readonly config: FinTSConfig;
  readonly entries: readonly unknown[];
  readonly configured: ConfiguredNames;
  readonly listed: ListedIbans;
  readonly discoveries: readonly Segment[];
  readonly sdk: SdkCall;
}

export function entryLabeling(
  config: FinTSConfig,
  configured: ConfiguredNames,
  listed: ListedIbans,
  discoveries: readonly Segment[],
  sdk: SdkCall,
): EntryLabeling {
  return { config, entries: userEntries(config), configured, listed, discoveries, sdk };
}

export function labelEntry(entry: unknown, position: number, labeling: EntryLabeling): AccountLabels {
  const { config, entries, configured, listed, discoveries, sdk } = labeling;
  const fields: Record<string, unknown> = isRecord(entry) ? entry : {};
  return Object.freeze({
    position,
    type: accountTypeLabel(fields),
    currency: currencyLabel(fields.currency),
    iban: ibanLabel(fields, listed),
    statements: listsOwnOrder(fields, 'HKKAZ') || listsOwnOrder(fields, 'HKCAZ'),
    balance: listsOwnOrder(fields, 'HKSAL'),
    depot: listsOwnOrder(fields, 'HKWPD'),
    supported: isReadableEntry(entry, config, discoveries, sdk),
    configured: configuredName(entry, entries, configured),
  });
}

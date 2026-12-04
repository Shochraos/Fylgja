import type { FinTSConfig, Segment } from 'lib-fints';
import { bankKindOf, type ListedEntry } from '../listed-entry';
import { isRecord } from './checks';
import { type AccountLabels, type ConfiguredNames, type ListedIbans, labelAccounts, userEntries } from './ing-account-labels';
import { selectDepot } from './ing-depot-match';
import type { SdkCall } from './library-calls';

function listedIban(iban: unknown): string | null {
  return typeof iban === 'string' && /^[A-Z]{2}\d{2}[A-Z0-9]{1,30}$/.test(iban) ? iban : null;
}

function listedCurrency(currency: unknown): string | null {
  return typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : null;
}

function listedDepotNumber(accountNumber: unknown): string | null {
  return typeof accountNumber === 'string' && /^\d{1,10}$/.test(accountNumber) ? accountNumber.padStart(10, '0') : null;
}

function isSelectableDepot(entry: unknown, entries: readonly unknown[], depotNumber: string, config: FinTSConfig, sdk: SdkCall): boolean {
  try {
    const selection = selectDepot(entries, depotNumber, config, sdk);
    return selection.kind === 'selected' && selection.entry === entry;
  } catch {
    return false;
  }
}

function identify(entry: unknown, labels: AccountLabels, entries: readonly unknown[], config: FinTSConfig, sdk: SdkCall): ListedEntry {
  const fields: Record<string, unknown> = isRecord(entry) ? entry : {};
  const code = typeof fields.accountTypeCode === 'number' ? fields.accountTypeCode : undefined;
  const shared = { labels, currency: listedCurrency(fields.currency), bankKind: bankKindOf(code) };
  if (labels.depot) {
    const depotNumber = listedDepotNumber(fields.accountNumber);
    const supported = depotNumber !== null && isSelectableDepot(entry, entries, depotNumber, config, sdk);
    return Object.freeze({ ...shared, entryKind: 'depot', iban: null, depotNumber, supported });
  }
  const iban = listedIban(fields.iban);
  return Object.freeze({ ...shared, entryKind: 'account', iban, depotNumber: null, supported: iban !== null && labels.supported });
}

export function listEntries(
  config: FinTSConfig,
  configured: ConfiguredNames,
  listed: ListedIbans,
  discoveries: readonly Segment[],
  sdk: SdkCall,
): readonly ListedEntry[] {
  const entries = userEntries(config);
  const labels = labelAccounts(config, configured, listed, discoveries, sdk);
  return Object.freeze(labels.map((entryLabels, index) => identify(entries[index], entryLabels, entries, config, sdk)));
}

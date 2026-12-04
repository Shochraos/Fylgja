import type { FinTSConfig, Segment } from 'lib-fints';
import { bankKindOf, type ListedEntry } from '../listed-entry';
import { isRecord } from './checks';
import { type AccountLabels, type ConfiguredNames, type ListedIbans, labelAccounts, userEntries } from './ing-account-labels';
import { selectByIban } from './ing-account-match';
import { availableReadOrders } from './ing-bank-parameters';
import { sendableDepot } from './ing-depot-read';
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

function isSendableDepot(entry: unknown, depotNumber: string, config: FinTSConfig, sdk: SdkCall): boolean {
  try {
    return sendableDepot(config, depotNumber, sdk).entry === entry;
  } catch {
    return false;
  }
}

function hasSendableOrders(entry: unknown, iban: string, config: FinTSConfig, sdk: SdkCall): boolean {
  try {
    const selection = selectByIban(config.bankingInformation.upd?.bankAccounts, iban);
    return selection.kind === 'selected' && selection.entry === entry && !availableReadOrders(config, selection.entry, sdk).tanRequired;
  } catch {
    return false;
  }
}

function identify(entry: unknown, labels: AccountLabels, config: FinTSConfig, sdk: SdkCall): ListedEntry<AccountLabels> {
  const fields: Record<string, unknown> = isRecord(entry) ? entry : {};
  const code = typeof fields.accountTypeCode === 'number' ? fields.accountTypeCode : undefined;
  const shared = { labels, currency: listedCurrency(fields.currency), bankKind: bankKindOf(code) };
  if (labels.depot) {
    const depotNumber = listedDepotNumber(fields.accountNumber);
    const supported = depotNumber !== null && isSendableDepot(entry, depotNumber, config, sdk);
    return Object.freeze({ ...shared, entryKind: 'depot', iban: null, depotNumber, supported });
  }
  const iban = listedIban(fields.iban);
  return Object.freeze({
    ...shared,
    entryKind: 'account',
    iban,
    depotNumber: null,
    supported: iban !== null && labels.supported && hasSendableOrders(entry, iban, config, sdk),
  });
}

export function listEntries(
  config: FinTSConfig,
  configured: ConfiguredNames,
  listed: ListedIbans,
  discoveries: readonly Segment[],
  sdk: SdkCall,
): readonly ListedEntry<AccountLabels>[] {
  const entries = userEntries(config);
  const labels = labelAccounts(config, configured, listed, discoveries, sdk);
  return Object.freeze(labels.map((entryLabels, index) => identify(entries[index], entryLabels, config, sdk)));
}

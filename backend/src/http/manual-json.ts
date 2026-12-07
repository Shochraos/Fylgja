import type { ManualEntryFigures } from '../net-worth/figures';
import type { ManualListing } from '../storage/postgres-manual-accounts';

export function manualEntryJson({ day, amountMinor, paidInMinor }: ManualEntryFigures) {
  return { day, amountMinor: amountMinor.toString(), paidInMinor: paidInMinor === null ? null : paidInMinor.toString() };
}

export function manualListingJson({ banks, accounts }: ManualListing) {
  return {
    banks: banks.map(({ id, name }) => ({ id, name })),
    accounts: accounts.map(({ id, bankId, displayName, kind, currency, latest }) => ({
      id,
      bankId,
      displayName,
      kind,
      currency,
      latest: latest === null ? null : manualEntryJson(latest),
    })),
  };
}

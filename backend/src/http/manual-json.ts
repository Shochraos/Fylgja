import type { ManualAccountKind } from '../manual-accounts/manual-account-kind';
import { reportedPaidIn } from '../manual-accounts/reported-paid-in';
import type { ManualEntryFigures } from '../net-worth/figures';
import type { ManualListing } from '../storage/postgres-manual-accounts';

export function manualEntryJson(kind: ManualAccountKind, { day, amountMinor, paidInMinor }: ManualEntryFigures) {
  const paidIn = reportedPaidIn(kind, paidInMinor);
  return { day, amountMinor: amountMinor.toString(), paidInMinor: paidIn === null ? null : paidIn.toString() };
}

export function manualListingJson({ banks, accounts }: ManualListing) {
  return {
    banks: banks.map(({ id, name }) => ({ id, name })),
    accounts: accounts.map(({ id, role, sharedBy, bankId, displayName, kind, currency, latest }) => ({
      id,
      role,
      sharedBy,
      bankId,
      displayName,
      kind,
      currency,
      latest: latest === null ? null : manualEntryJson(kind, latest),
    })),
  };
}

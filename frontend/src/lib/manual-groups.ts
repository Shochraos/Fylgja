import type { ManualAccount, ManualBank, ManualListing } from './manual-banks';

// How the Banks and sync tab groups the manual accounts the user owns: one
// group per manual bank in creation order, banks without accounts included,
// then the accounts under no bank. Accounts others share with the user belong
// to the dashboard, not here.

export interface ManualGroup {
  /** `null` for the accounts under no bank. */
  readonly bank: ManualBank | null;
  readonly accounts: readonly ManualAccount[];
}

export function manualGroupsOf({ banks, accounts }: ManualListing): readonly ManualGroup[] {
  const owned = accounts.filter(({ role }) => role === 'owner');
  const groups: ManualGroup[] = banks.map((bank) => ({ bank, accounts: owned.filter(({ bankId }) => bankId === bank.id) }));
  const unbanked = owned.filter(({ bankId }) => bankId === null);
  return unbanked.length === 0 ? groups : [...groups, { bank: null, accounts: unbanked }];
}

/** The newest entry day of any account in the group, or `null` before the first entry. */
export function newestDayOf(accounts: readonly ManualAccount[]): string | null {
  let newest: string | null = null;
  for (const { latest } of accounts) {
    if (latest !== null && (newest === null || latest.day > newest)) newest = latest.day;
  }
  return newest;
}

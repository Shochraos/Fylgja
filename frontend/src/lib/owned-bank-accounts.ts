import type { Overview } from './dashboard-reads';

// The bank accounts of the overview the user owns or co-owns: only those have
// bookings the recent transactions may list.

type BankAccount = Extract<Overview['banks'][number]['items'][number], { kind: 'account' }>;

/** The bank accounts the user owns or co-owns, from the bank groups and the shared items. */
export function ownedBankAccounts(overview: Overview): BankAccount[] {
  return [...overview.banks.flatMap((group) => group.items), ...overview.shared.flatMap((group) => group.items)].filter(
    (item): item is BankAccount => item.kind === 'account' && item.role === 'owner',
  );
}

/** Whether the user owns or co-owns any bank account: without one the recent transactions have nothing to list. */
export function ownsBankAccount(overview: Overview): boolean {
  return ownedBankAccounts(overview).length > 0;
}

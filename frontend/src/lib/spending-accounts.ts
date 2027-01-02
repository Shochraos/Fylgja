import type { BankAccount } from './owned-bank-accounts';

// Which of the user's own bank accounts the spending figures count: all but the
// savings accounts, because the money passes through the others. Flow names the
// savings accounts that money came from or went to.

export interface SpendingAccounts {
  /** The accounts whose bookings are income and spending. */
  readonly counted: readonly BankAccount[];
  /** The savings accounts left out of `counted`. */
  readonly savings: readonly BankAccount[];
}

/** The split of the user's own bank accounts; a user who owns only savings accounts has all of them counted. */
export function spendingAccounts(owned: readonly BankAccount[]): SpendingAccounts {
  const counted = owned.filter(({ accountKind }) => accountKind !== 'savings');
  if (counted.length === 0) return { counted: owned, savings: [] };
  return { counted, savings: owned.filter(({ accountKind }) => accountKind === 'savings') };
}

/** The account IDs a spending read asks for; `null` while every owned account counts, which is the API's default. */
export function askedAccounts({ counted, savings }: SpendingAccounts): readonly string[] | null {
  return savings.length === 0 ? null : counted.map(({ id }) => id);
}

import type { Overview } from './dashboard-reads';

// The currency the forecast page writes new planned events and the amount
// assumptions in: that of the forecast's cash accounts, which share one by
// construction (`forecastAccounts`), else that of the first checking account
// the user owns.

type OverviewItem = Overview['banks'][number]['items'][number] | Overview['shared'][number]['items'][number];
type BankAccount = Extract<OverviewItem, { kind: 'account' }>;

/** The display currency for the cash accounts `accounts` (`null` when the forecast cannot read them); `null` without either. */
export function forecastDisplayCurrency(overview: Overview, accounts: readonly string[] | null): string | null {
  const bankAccounts = [...overview.banks, ...overview.shared]
    .flatMap((group): readonly OverviewItem[] => group.items)
    .filter((item): item is BankAccount => item.kind === 'account');
  const [first] = accounts ?? [];
  const forecastAccount = first === undefined ? undefined : bankAccounts.find((account) => account.id === first);
  if (forecastAccount !== undefined) return forecastAccount.currency;
  return bankAccounts.find((account) => account.role === 'owner' && account.accountKind === 'checking')?.currency ?? null;
}

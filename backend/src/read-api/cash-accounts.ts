import type { CashAccount, CoveredAccount } from '../forecast/forecast-types';
import type { AccountFigures } from '../storage/postgres-net-worth-reads';

export type InputRefusal = 'notFound' | 'invalidRequest';

/** An account gives history when the user owns it and its login still syncs it (B1). */
export function isHistoryAccount(account: AccountFigures): boolean {
  return account.role === 'owner' && account.synced;
}

/** The chosen cash accounts: each readable, owned and synced, all in one currency; by default the owned, synced checking accounts (B1). */
export function cashAccountsOf(accounts: readonly AccountFigures[], ids: readonly string[] | undefined): AccountFigures[] | InputRefusal {
  const history = accounts.filter(isHistoryAccount);
  let chosen = history.filter((account) => account.accountKind === 'checking');
  if (ids !== undefined) {
    const picked = [...new Set(ids.map((id) => id.toLowerCase()))].map((id) => accounts.find((account) => account.id === id));
    if (picked.some((account) => account === undefined)) return 'notFound';
    chosen = picked.filter((account): account is AccountFigures => account !== undefined);
    if (!chosen.every(isHistoryAccount)) return 'invalidRequest';
  }
  return new Set(chosen.map((account) => account.currency)).size > 1 ? 'invalidRequest' : chosen;
}

export function coveredAccount({ id, currency, coveredFrom, through }: AccountFigures): CoveredAccount {
  return { id, currency, coveredFrom, through };
}

export function cashAccount(account: AccountFigures): CashAccount {
  return { ...coveredAccount(account), currentMinor: account.current?.amountMinor ?? null };
}

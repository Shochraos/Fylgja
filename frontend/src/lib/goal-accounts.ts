import type { Overview } from './dashboard-reads';
import type { Goal } from './goal-reads';
import { maskedNumber } from './masked-number';
import { ownedBankAccounts } from './owned-bank-accounts';

// What a savings goal can count: the user's own bank accounts, their own
// manual accounts for a balance, or payments kept elsewhere in the currency of
// one of the bank accounts they leave from.

export interface GoalAccount {
  /** The account's ID, or the currency behind `elsewhere:`. */
  readonly value: string;
  /** `null` for money kept elsewhere. */
  readonly accountId: string | null;
  readonly label: string;
  /** The last characters of a bank account's number. */
  readonly number: string | null;
  readonly currency: string;
}

export interface GoalAccounts {
  /** Where tagged bookings can be: the bank accounts, then elsewhere per currency. */
  readonly tagged: readonly GoalAccount[];
  /** Whose balance can count: the bank accounts, then the manual ones. */
  readonly balance: readonly GoalAccount[];
}

export function goalAccounts(overview: Overview): GoalAccounts {
  const bank = ownedBankAccounts(overview).map(
    ({ id, displayName, iban, currency }): GoalAccount => ({
      value: id,
      accountId: id,
      label: displayName,
      number: maskedNumber(iban),
      currency,
    }),
  );
  const manual = overview.manual
    .flatMap(({ items }) => items)
    .filter(({ role }) => role === 'owner')
    .map(({ id, displayName, currency }): GoalAccount => ({ value: id, accountId: id, label: displayName, number: null, currency }));
  const currencies = [...new Set(bank.map(({ currency }) => currency))];
  const elsewhere = currencies.map(
    (currency): GoalAccount => ({
      value: `elsewhere:${currency}`,
      accountId: null,
      label: currencies.length === 1 ? 'Elsewhere' : `Elsewhere (${currency})`,
      number: null,
      currency,
    }),
  );
  return { tagged: [...bank, ...elsewhere], balance: [...bank, ...manual] };
}

/** The accounts a stored goal may move to; `null` when its account stays as it is. */
export function accountsForChange(goal: Goal, accounts: GoalAccounts): readonly GoalAccount[] | null {
  if (goal.kind === 'elsewhere' || (goal.kind === 'account' && goal.account !== null)) return null;
  const offered = goal.kind === 'balance' ? accounts.balance : accounts.tagged;
  return offered.filter(({ accountId, currency }) => accountId !== null && currency === goal.currency);
}

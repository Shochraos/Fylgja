import type { Overview } from './dashboard-reads';

// Which net worth switches of the page settings change anything for the user.
// Only the items the user owns decide: one that is only shared for viewing does
// not count in their net worth. An item without a balance decides too.

export interface NetWorthSwitches {
  /** Count investments: the user owns a depot or a manual securities account. */
  readonly investments: boolean;
  /** Subtract credit cards: the user owns a credit card account. */
  readonly creditCards: boolean;
}

export function netWorthSwitches(overview: Overview): NetWorthSwitches {
  const groups = [...overview.banks, ...overview.manual, ...overview.shared];
  const owned = groups.flatMap(({ items }): Overview['shared'][number]['items'] => items).filter(({ role }) => role === 'owner');
  return {
    investments: owned.some((item) => item.kind === 'depot' || item.accountKind === 'securities'),
    creditCards: owned.some((item) => item.kind !== 'depot' && item.accountKind === 'creditCard'),
  };
}

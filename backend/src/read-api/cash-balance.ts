import { addDays, daysOfMonth, isCalendarMonth, previousMonth } from '../dates/calendar-month';
import { cashSeries } from '../net-worth/cash-series';
import type { AccountFigures } from '../storage/postgres-net-worth-reads';

export interface CashDay {
  readonly day: string;
  readonly amountMinor: bigint | null;
}

export interface CashBalance {
  readonly month: string;
  readonly currency: string | null;
  readonly days: readonly CashDay[];
  readonly previousDays: readonly CashDay[];
  readonly current: {
    readonly amountMinor: bigint;
    readonly observedAt: Date;
    /** The sum once the pending entries of the accounts are booked; null when none of them has any. */
    readonly afterPendingMinor: bigint | null;
  } | null;
}

export function cashBalanceSince(month: string): string {
  return addDays(`${previousMonth(month)}-01`, -1);
}

function chosenAccounts(accounts: readonly AccountFigures[], ids: readonly string[] | undefined): AccountFigures[] | 'notFound' {
  if (ids === undefined) return accounts.filter((account) => account.role === 'owner' && account.accountKind === 'checking');
  const chosen: AccountFigures[] = [];
  for (const id of new Set(ids)) {
    const account = accounts.find((candidate) => candidate.id === id);
    if (account === undefined) return 'notFound';
    chosen.push(account);
  }
  return chosen;
}

function currentSum(accounts: readonly AccountFigures[]): CashBalance['current'] {
  let amountMinor = 0n;
  let pendingMinor: bigint | null = null;
  let observedAt: Date | null = null;
  for (const { current, pendingMinor: pending } of accounts) {
    if (current === null) return null;
    amountMinor += current.amountMinor;
    if (pending !== null) pendingMinor = (pendingMinor ?? 0n) + pending;
    if (observedAt === null || current.observedAt < observedAt) observedAt = current.observedAt;
  }
  if (observedAt === null) return null;
  return { amountMinor, observedAt, afterPendingMinor: pendingMinor === null ? null : amountMinor + pendingMinor };
}

function cashDays(accounts: readonly AccountFigures[], month: string): CashDay[] {
  const days = daysOfMonth(month);
  const series =
    accounts.length === 0
      ? days.map(() => null)
      : cashSeries(
          accounts.map((account) => account.history),
          days,
        );
  return days.map((day, index) => ({ day, amountMinor: series[index] ?? null }));
}

export function cashBalanceOf(
  accounts: readonly AccountFigures[],
  month: string,
  ids: readonly string[] | undefined,
): CashBalance | 'notFound' | 'invalidRequest' {
  if (!isCalendarMonth(month)) return 'invalidRequest';
  const chosen = chosenAccounts(accounts, ids);
  if (chosen === 'notFound') return 'notFound';
  const currencies = new Set(chosen.map((account) => account.currency));
  if (currencies.size > 1) return 'invalidRequest';
  return {
    month,
    currency: [...currencies][0] ?? null,
    days: cashDays(chosen, month),
    previousDays: cashDays(chosen, previousMonth(month)),
    current: currentSum(chosen),
  };
}

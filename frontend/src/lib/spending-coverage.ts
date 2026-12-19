import type { Overview } from './dashboard-reads';
import { type DayRange, monthDays, previousDay } from './spending-periods';

// Whether a period's spending is fully synced, so that no booking can be
// missing (spec, Coverage; rulings 16 and 18). The accounts that count are the
// bank accounts the user owns or co-owns that a bank login still syncs:
// detached accounts (`synced: false`) never get newer data and would leave the
// period "not synced" for good.

/** A bank account item of the overview. */
export type OverviewAccount = Extract<Overview['banks'][number]['items'][number], { kind: 'account' }>;

export type Coverage =
  | { readonly state: 'covered' }
  /**
   * Some days may be missing. `from` to `to` are the days every counted account read: the
   * latest first fully read day and the earliest last one. Both `null` when one never read
   * or when the accounts' read days do not overlap, so the range is never inverted.
   */
  | { readonly state: 'partial'; readonly from: string | null; readonly to: string | null }
  /** No owned, synced bank account: there is nothing to judge coverage by. */
  | { readonly state: 'none' };

const countedAccounts = (accounts: readonly OverviewAccount[]) =>
  accounts.filter((account) => account.kind === 'account' && account.role === 'owner' && account.synced);

/** The days every account in `counted` read; `null` when one never read or their days do not overlap. */
function sharedDays(counted: readonly OverviewAccount[]): DayRange | null {
  let from = '';
  let to = '';
  for (const { coveredFrom, through } of counted) {
    if (coveredFrom === null || through === null) return null;
    if (coveredFrom > from) from = coveredFrom;
    if (to === '' || through < to) to = through;
  }
  return from <= to ? { from, to } : null;
}

/**
 * The last day of `range` a sync can have read on `today`: its own last day, or yesterday when it runs to
 * today or later, because a sync never reads today.
 */
export function lastReadableDay(range: DayRange, today: string): string {
  const yesterday = previousDay(today);
  if (range.to < yesterday) return range.to;
  return yesterday;
}

/** The coverage of `range` on `today` by the owned, synced bank accounts among `accounts`. */
export function coverage(accounts: readonly OverviewAccount[], range: DayRange, today: string): Coverage {
  const counted = countedAccounts(accounts);
  if (counted.length === 0) return { state: 'none' };
  const shared = sharedDays(counted);
  if (shared === null) return { state: 'partial', from: null, to: null };
  const covered = shared.from <= range.from && shared.to >= lastReadableDay(range, today);
  return covered ? { state: 'covered' } : { state: 'partial', ...shared };
}

/** How much of a month the counted accounts cover: every day it needs, some day, or no day at all. */
export type MonthCoverage = 'covered' | 'partial' | 'none';

/**
 * The coverage of `month` (`YYYY-MM`) on `today`: `covered` as `coverage` judges the month's days; `partial`
 * when the month overlaps the days every counted account read; `none` otherwise (no shared day at all, or
 * none in this month). Without counted accounts it is `covered`.
 */
export function monthCoverage(accounts: readonly OverviewAccount[], month: string, today: string): MonthCoverage {
  const days = monthDays(month);
  const state = coverage(accounts, days, today);
  if (state.state !== 'partial') return 'covered';
  if (state.from === null || state.to === null) return 'none';
  return days.to < state.from || days.from > state.to ? 'none' : 'partial';
}

import type { Overview } from './dashboard-reads';
import type { DayRange } from './spending-periods';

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
   * Some days may be missing. `from` is the latest first fully read day and `to` the
   * earliest last one among the counted accounts; both `null` when one never read.
   */
  | { readonly state: 'partial'; readonly from: string | null; readonly to: string | null }
  /** No owned, synced bank account: there is nothing to judge coverage by. */
  | { readonly state: 'none' };

/** The coverage of `range` on `today` by the owned, synced bank accounts among `accounts`. */
export function coverage(accounts: readonly OverviewAccount[], range: DayRange, today: string): Coverage {
  const counted = accounts.filter((account) => account.kind === 'account' && account.role === 'owner' && account.synced);
  if (counted.length === 0) return { state: 'none' };
  let from = '';
  let to = '';
  for (const { coveredFrom, through } of counted) {
    if (coveredFrom === null || through === null) return { state: 'partial', from: null, to: null };
    if (coveredFrom > from) from = coveredFrom;
    if (to === '' || through < to) to = through;
  }
  const needed = range.to < today ? range.to : today;
  return from <= range.from && to >= needed ? { state: 'covered' } : { state: 'partial', from, to };
}

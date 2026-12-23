import { addDays, daysBetween } from '../dates/calendar-month';
import { balanceAt } from '../net-worth/account-day-balance';
import type { AccountHistory } from '../net-worth/figures';
import { maxPathReplays } from './balance-path';

/** The most days of balances that the model reads. More of them made it less accurate. */
export const maxSeriesDays = 1024;

/** How many days apart the older versions of a series end, and how far ahead of its end each one is compared. */
export const replayDays = 30;

/** The fewest days of balances that the model forecasts from. */
export const minSeriesDays = 60;

/** The summed balance of the cash accounts at the end of each day, the first and the last day included. */
export interface BalanceSeries {
  readonly from: string;
  readonly through: string;
  readonly balances: readonly bigint[];
}

function later(left: string, right: string): string {
  return left > right ? left : right;
}

/**
 * The series up to `through`, from the first day that every account covers but at most 1,024 days long. None when an
 * account has no balance on that last day.
 */
export function balanceSeries(histories: readonly (AccountHistory | null)[], through: string): BalanceSeries | undefined {
  let from = addDays(through, 1 - maxSeriesDays);
  for (const history of histories) {
    if (balanceAt(history, through) === null) return undefined;
    from = later(from, history?.coverageFrom ?? from);
  }
  const balances = Array<bigint>(daysBetween(from, through) + 1).fill(0n);
  for (const history of histories) {
    const booked = new Map(history?.dailySums.map(({ day, amountMinor }) => [day, amountMinor]));
    let balance = balanceAt(history, through) ?? 0n;
    for (let index = balances.length - 1, day = through; index >= 0; index -= 1, day = addDays(day, -1)) {
      balances[index] = (balances[index] ?? 0n) + balance;
      balance -= booked.get(day) ?? 0n;
    }
  }
  return { from, through, balances };
}

/** The series as it was 30, 60, … days before its end, the newest first: at most 6, each of at least 60 days. */
export function olderVersions({ from, through, balances }: BalanceSeries): readonly BalanceSeries[] {
  const versions: BalanceSeries[] = [];
  for (let index = 1; index <= maxPathReplays; index += 1) {
    const length = balances.length - index * replayDays;
    if (length < minSeriesDays) break;
    versions.push({ from, through: addDays(through, -index * replayDays), balances: balances.slice(0, length) });
  }
  return versions;
}

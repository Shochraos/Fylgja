import { addDays, lastDayOfPreviousMonth, monthOf, previousMonth } from '../dates/calendar-month';
import type { CashAccount, CoveredAccount } from './forecast-types';

const maxHistoryMonths = 12;

/** The complete months without which nothing is forecast. */
export const requiredHistoryMonths = 2;

export function monthEnd(month: string): string {
  return lastDayOfPreviousMonth(addDays(`${month}-01`, 31));
}

export function coversMonth(account: CoveredAccount, month: string): boolean {
  if (account.coveredFrom === null || account.through === null) return false;
  return account.coveredFrom <= `${month}-01` && account.through >= monthEnd(month);
}

/**
 * The first day the monthly sums are read from: `since`, or the first day of the month 12 months before the earliest
 * `through` when that is earlier, because an account that stopped syncing has its history months before `since` (R1).
 */
export function sumsSince(throughs: readonly (string | null)[], since: string): string {
  const earliest = throughs.reduce<string | undefined>(
    (min, day) => (day !== null && (min === undefined || day < min) ? day : min),
    undefined,
  );
  if (earliest === undefined) return since;
  let month = monthOf(earliest);
  for (let index = 0; index < maxHistoryMonths; index += 1) month = previousMonth(month);
  return `${month}-01` < since ? `${month}-01` : since;
}

/** The newest run of consecutive months before today's that every cash account covers, at most 12, ascending (R1). */
export function historyMonths(cash: readonly CashAccount[], today: string): readonly string[] {
  if (cash.length === 0 || cash.some((account) => account.currentMinor === null || account.coveredFrom === null)) return [];
  const earliest = monthOf(
    cash
      .map((account) => account.coveredFrom ?? '')
      .sort()
      .at(-1) ?? '',
  );
  const months: string[] = [];
  for (let month = previousMonth(monthOf(today)); month >= earliest && months.length < maxHistoryMonths; month = previousMonth(month)) {
    if (cash.every((account) => coversMonth(account, month))) months.unshift(month);
    else if (months.length > 0) break;
  }
  return months;
}

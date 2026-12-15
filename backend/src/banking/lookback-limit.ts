import { addDays } from '../dates/calendar-month';

export function earliestLookbackDay(today: string, lookbackDays: number): string {
  return addDays(today, 1 - lookbackDays);
}

/**
 * The earliest day a planned read asks for: one day inside the bank's lookback,
 * because a bank can count the next day as its today from some evening hour on
 * and would then refuse its own first day.
 */
export function earliestRequestDay(today: string, lookbackDays: number): string {
  return addDays(earliestLookbackDay(today, lookbackDays), 1);
}

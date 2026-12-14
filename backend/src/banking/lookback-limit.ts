import { addDays } from '../dates/calendar-month';

export function earliestLookbackDay(today: string, lookbackDays: number): string {
  return addDays(today, 1 - lookbackDays);
}

import { daysBefore } from './fints/checks';

export function earliestLookbackDay(today: string, lookbackDays: number): string {
  return daysBefore(today, lookbackDays - 1);
}

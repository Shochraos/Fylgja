import { addDays } from '../dates/calendar-month';
import type { AccountHistory, DayWindow } from './figures';

export function coverageStart(anchor: DayWindow, windows: readonly DayWindow[]): string {
  let start = anchor.from;
  for (;;) {
    const reach = addDays(start, -1);
    const earlier = windows.find((window) => window.to >= reach && window.from < start);
    if (!earlier) return start;
    start = earlier.from;
  }
}

export function balanceAt(history: AccountHistory | null, day: string): bigint | null {
  if (!history || day < history.coverageFrom || day > history.closingDay) return null;
  let balance = history.closingMinor;
  for (const sum of history.dailySums) {
    if (sum.day > day && sum.day <= history.closingDay) balance -= sum.amountMinor;
  }
  return balance;
}

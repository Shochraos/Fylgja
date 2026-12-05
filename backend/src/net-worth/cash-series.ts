import { balanceAt } from './account-day-balance';
import type { AccountHistory } from './figures';

function sumAt(histories: readonly (AccountHistory | null)[], day: string): bigint | null {
  let sum = 0n;
  for (const history of histories) {
    const balance = balanceAt(history, day);
    if (balance === null) return null;
    sum += balance;
  }
  return sum;
}

export function cashSeries(histories: readonly (AccountHistory | null)[], days: readonly string[]): (bigint | null)[] {
  return days.map((day) => sumAt(histories, day));
}

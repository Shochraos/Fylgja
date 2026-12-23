import { daysBetween, monthOf } from '../dates/calendar-month';
import { type BalancePath, pathEnd } from './balance-path';
import { spreadOverDays } from './day-spread';
import type { ForecastDay, ScheduledEntry } from './forecast-types';

export interface ModelledCash {
  readonly path: BalancePath;
  /** The last day through which the cash accounts were read, on or after the path's own last balance day. */
  readonly anchor: string;
  /** The cash at the end of the anchor day. */
  readonly balanceMinor: bigint;
  /** The planned events after the anchor day, by day. The path knows none of them. */
  readonly events: readonly ScheduledEntry[];
  /** What the income assumption adds to the average income of a month. */
  readonly incomeChangeMinor: bigint;
}

interface PathDay {
  readonly low: bigint;
  readonly middle: bigint;
  readonly high: bigint;
}

function pathDay(path: BalancePath, day: string): PathDay {
  const index = daysBetween(path.through, day) - 1;
  if (index === -1) return { low: 0n, middle: 0n, high: 0n };
  const [low, middle, high] = [path.low[index], path.middle[index], path.high[index]];
  if (low === undefined || middle === undefined || high === undefined) throw new RangeError('a day outside the path');
  return { low, middle, high };
}

/**
 * The rules' projected days with the cash of the path, up to its last day, and its range. The days after it keep the rules'
 * daily changes, on from the path's last cash and without a range. Monthly payments stay listed and add nothing up to
 * there, because the path already continues them.
 */
export function withModelledCash(days: readonly ForecastDay[], cash: ModelledCash): readonly ForecastDay[] {
  const { path, anchor, balanceMinor, events, incomeChangeMinor } = cash;
  const lastDay = pathEnd(path);
  const base = balanceMinor - pathDay(path, anchor).middle;
  let plannedMinor = 0n;
  let nextEvent = 0;
  let incomeMinor = 0n;
  let month = '';
  let incomeShares: readonly bigint[] = [];
  let aboveRulesMinor = 0n;
  return days.map((day) => {
    if (day.day > lastDay) return { ...day, cashMinor: day.cashMinor + aboveRulesMinor };
    for (let event = events[nextEvent]; event !== undefined && event.day <= day.day; event = events[nextEvent]) {
      plannedMinor += event.amountMinor;
      nextEvent += 1;
    }
    if (monthOf(day.day) !== month) {
      month = monthOf(day.day);
      incomeShares = spreadOverDays(incomeChangeMinor, month);
    }
    incomeMinor += incomeShares[Number(day.day.slice(8)) - 1] ?? 0n;
    const { low, middle, high } = pathDay(path, day.day);
    const cashMinor = base + middle + plannedMinor + incomeMinor;
    aboveRulesMinor = cashMinor - day.cashMinor;
    return { ...day, cashMinor, range: { lowMinor: cashMinor - (middle - low), highMinor: cashMinor + (high - middle) } };
  });
}

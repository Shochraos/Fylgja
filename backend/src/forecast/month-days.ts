import { addDays, daysOfMonth, monthOf } from '../dates/calendar-month';
import { cashSeries } from '../net-worth/cash-series';
import type { AccountHistory } from '../net-worth/figures';
import type { CashRange, DayEntry, ForecastDay } from './forecast-types';
import { earliestLowest } from './lowest-cash';

export interface MonthDay {
  readonly day: string;
  /** Up to and including today. */
  readonly booked: boolean;
  /** The cash at the end of the day; null on a past day without a balance of every cash account. */
  readonly cashMinor: bigint | null;
  /** The model's likely range of the cash; null on a booked day and on the days that the rules project. */
  readonly range: CashRange | null;
  readonly entries: readonly DayEntry[];
}

export interface MonthDays {
  /** The cash at the end of the day before the month; null when unknown. */
  readonly startMinor: bigint | null;
  readonly days: readonly MonthDay[];
  /** The earliest day with the lowest known cash: after today in the current month, any day of another month. */
  readonly lowest: { readonly day: string; readonly amountMinor: bigint } | null;
}

export interface MonthDaysInput {
  readonly month: string;
  readonly today: string;
  /** The cash accounts' current balances together. */
  readonly todayMinor: bigint;
  readonly histories: readonly (AccountHistory | null)[];
  /** The projected days after today, at least through the month's end. */
  readonly projected: readonly ForecastDay[];
  /** The entries up to today, by day. */
  readonly booked: ReadonlyMap<string, readonly DayEntry[]>;
}

/** The month's days: the booked balances before today, the current balances today and the projection after it. */
export function monthDays({ month, today, todayMinor, histories, projected, booked }: MonthDaysInput): MonthDays {
  const projection = new Map(projected.map((day) => [day.day, day]));
  const dates = [addDays(`${month}-01`, -1), ...daysOfMonth(month)];
  const balances = cashSeries(histories, dates);
  const [before, ...days] = dates.map((day, index): MonthDay => {
    if (day > today) {
      const { cashMinor = null, range = null, entries = [] } = projection.get(day) ?? {};
      return { day, booked: false, cashMinor, range, entries };
    }
    const cashMinor = day === today ? todayMinor : (balances[index] ?? null);
    return { day, booked: true, cashMinor, range: null, entries: booked.get(day) ?? [] };
  });
  const compared = month === monthOf(today) ? days.filter((day) => !day.booked) : days;
  return { startMinor: before?.cashMinor ?? null, days, lowest: earliestLowest(compared) ?? null };
}

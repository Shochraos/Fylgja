import { monthOf } from '../dates/calendar-month';
import { balanceAt } from '../net-worth/account-day-balance';
import type { AccountHistory, ManualEntryFigures } from '../net-worth/figures';
import { entryAt, newestEntry } from '../net-worth/manual-balance';
import type { GoalKind } from './goal-kinds';

/** What counts towards one goal, now and at the end of each day. */
export interface SavedAmounts {
  readonly nowMinor: bigint;
  readonly at: (day: string) => bigint | null;
  /** The first day with a known amount; null when every day has one. */
  readonly knownFrom: string | null;
  /** The first month whose change says how fast the goal grows; null when every known month does. */
  readonly paceFrom: string | null;
}

interface DayAmount {
  readonly day: string;
  readonly amountMinor: bigint;
}

export interface TaggedGoal {
  readonly kind: Exclude<GoalKind, 'balance'>;
  readonly startingMinor: bigint;
  readonly createdDay: string;
  /** The tagged bookings by booking day, with the amounts the bank gave them. */
  readonly bookings: readonly DayAmount[];
}

export function earliestDay(day: string, others: readonly string[]): string {
  return [day, ...others].sort()[0] ?? day;
}

/** Bookings on the goal's account count with their sign; for money kept elsewhere, what leaves an account adds. */
export function taggedAmounts({ kind, startingMinor, createdDay, bookings }: TaggedGoal): SavedAmounts {
  const savedWith = (counted: readonly DayAmount[]): bigint => {
    const total = counted.reduce((sum, { amountMinor }) => sum + amountMinor, 0n);
    return startingMinor + (kind === 'elsewhere' ? -total : total);
  };
  const firstDay = earliestDay(
    createdDay,
    bookings.map(({ day }) => day),
  );
  return {
    nowMinor: savedWith(bookings),
    at: (day) => savedWith(bookings.filter((booking) => booking.day <= day)),
    knownFrom: null,
    paceFrom: monthOf(firstDay),
  };
}

/** Null before the account's first balance. */
export function bankAmounts(currentMinor: bigint | null, history: AccountHistory | null): SavedAmounts | null {
  if (currentMinor === null) return null;
  return {
    nowMinor: currentMinor,
    at: (day) => balanceAt(history, day),
    knownFrom: history?.coverageFrom ?? null,
    paceFrom: null,
  };
}

/** Null before the account's first entry. */
export function manualAmounts(entries: readonly ManualEntryFigures[]): SavedAmounts | null {
  const newest = newestEntry(entries);
  if (newest === null) return null;
  return {
    nowMinor: newest.amountMinor,
    at: (day) => entryAt(entries, day)?.amountMinor ?? null,
    knownFrom: earliestDay(
      newest.day,
      entries.map(({ day }) => day),
    ),
    paceFrom: null,
  };
}

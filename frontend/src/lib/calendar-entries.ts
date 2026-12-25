import type { TransactionEntry } from './category-reads';
import type { ForecastViewOptions } from './view-options';

// Which entries and transactions of a day the forecast calendar shows, and how
// many of a day's entries fit its cell.

/** The calendar's switch: the monthly entries and planned events, or every booking too. */
export type CalendarEntriesMode = ForecastViewOptions['calendarEntries'];

/** The entries `mode` shows: `recurring` leaves out the other bookings. */
export function entriesInMode<T extends { readonly kind: string }>(entries: readonly T[], mode: CalendarEntriesMode): readonly T[] {
  return mode === 'all' ? entries : entries.filter(({ kind }) => kind !== 'other');
}

/**
 * The transactions of a day that `mode` shows: `recurring` keeps the bookings that the day's calendar entries count as
 * monthly, and no pending transaction, because those entries are booked.
 */
export function transactionsInMode(
  transactions: readonly TransactionEntry[],
  entries: readonly { readonly kind: string; readonly sourceId: string }[],
  mode: CalendarEntriesMode,
): readonly TransactionEntry[] {
  if (mode === 'all') return transactions;
  const recurring = new Set(entriesInMode(entries, mode).map(({ sourceId }) => sourceId));
  return transactions.filter((transaction) => transaction.kind === 'booked' && recurring.has(transaction.id));
}

interface CellRoom {
  /** How many entries fit when none is left out. */
  readonly whole: number;
  /** How many fit beside the count of the others. */
  readonly beside: number;
}

/** A cell's three rows: three chips, or two and the count. */
export const chipRoom: CellRoom = { whole: 3, beside: 2 };

/** The dots of a narrow cell: six, or three and the count. */
export const dotRoom: CellRoom = { whole: 6, beside: 3 };

/** The first entries that fit `room`, and the number of entries left out. */
export function fitEntries<T>(entries: readonly T[], room: CellRoom): { readonly shown: readonly T[]; readonly more: number } {
  const shown = entries.length > room.whole ? entries.slice(0, room.beside) : entries;
  return { shown, more: entries.length - shown.length };
}

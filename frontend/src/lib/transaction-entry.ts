import type { TransactionEntry } from './category-reads';

// What the transactions table and the details of a transaction both say of an entry.

/** A row's key: a booking's ID, or a pending entry's account and position. */
export function entryKey(entry: TransactionEntry): string {
  return entry.kind === 'booked' ? entry.id : `pending-${entry.account.id}-${entry.position}`;
}

/** The date a row shows: a pending entry without a booking date shows its value date. */
export function dayOf(entry: TransactionEntry): string | null {
  return entry.bookingDate ?? entry.valueDate;
}

export function descriptionOf({ description }: TransactionEntry): string {
  return description ?? 'No description';
}

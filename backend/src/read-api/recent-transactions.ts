import type { BookedRow, PendingRow } from '../storage/postgres-transaction-reads';

export type RecentEntry = ({ readonly kind: 'booked' } & BookedRow) | ({ readonly kind: 'pending' } & PendingRow);

function dayOf(entry: RecentEntry): string {
  return entry.kind === 'booked' ? entry.bookingDate : (entry.bookingDate ?? entry.valueDate ?? '');
}

function ascending(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function sameDayOrder(left: RecentEntry, right: RecentEntry): number {
  if (left.kind === 'pending' && right.kind === 'pending')
    return ascending(left.accountId, right.accountId) || left.position - right.position;
  if (left.kind === 'booked' && right.kind === 'booked') return ascending(right.id, left.id);
  return left.kind === 'pending' ? -1 : 1;
}

function newerFirst(left: RecentEntry, right: RecentEntry): number {
  return ascending(dayOf(right), dayOf(left)) || sameDayOrder(left, right);
}

export function newestFirst(booked: readonly BookedRow[], pending: readonly PendingRow[], limit: number): RecentEntry[] {
  const entries: RecentEntry[] = [
    ...booked.map((row) => ({ kind: 'booked' as const, ...row })),
    ...pending.map((row) => ({ kind: 'pending' as const, ...row })),
  ];
  return entries.sort(newerFirst).slice(0, limit);
}

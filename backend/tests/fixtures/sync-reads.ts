import type { BookedBalance, Booking, PendingEntry, ReadAccount, ReadResult } from '../../src/banking/fints/types';
import type { MemoryAccountStore } from './memory-account-store';

export const january = { accountKey: 'synthetic-account', from: '2026-01-01', to: '2026-01-31' } as const;
export const loginKey = '50010517';
export const balance: BookedBalance = {
  kind: 'booked',
  amountMinor: 9_007_199_254_740_993n,
  currency: 'EUR',
  observedAt: '2026-01-31T10:00:00.000Z',
};
export const purchase: Booking = {
  entryStatus: 'booked',
  bookingDate: '2026-01-18',
  valueDate: '2026-01-19',
  amountMinor: -550n,
  currency: 'EUR',
  description: 'synthetic purchase text',
};
export const later: Booking = { ...purchase, bookingDate: '2026-01-20', valueDate: '2026-01-21' };
export const reserved: PendingEntry = {
  bookingDate: '2026-01-30',
  valueDate: '2026-01-31',
  amountMinor: -1999n,
  currency: 'EUR',
  bankReference: 'synthetic pending reference',
  description: 'synthetic pending text',
};
export const undated: PendingEntry = { valueDate: '2026-02-02', amountMinor: 700n, currency: 'EUR' };

export function confirmed(
  bookings: readonly Booking[],
  session = 'session-v1',
  observedAt = balance.observedAt,
  pending: readonly PendingEntry[] = [],
  day: string = january.to,
): ReadResult {
  const closingBalance = { day, amountMinor: balance.amountMinor, currency: 'EUR' };
  return { kind: 'complete', bookings, pending, balance: { ...balance, observedAt }, closingBalance, session };
}

export function reader(bookings: readonly Booking[], session?: string, observedAt?: string): ReadAccount {
  return async (window) => confirmed(bookings, session, observedAt, [], window.to);
}

export function persisted(store: MemoryAccountStore) {
  const { held: _held, runs: _runs, ...kept } = store.data;
  return structuredClone(kept);
}

export function lastResult(store: MemoryAccountStore) {
  return store.data.runs.at(-1)?.result;
}

export function ids(bookings: readonly { readonly id: string }[] | undefined): string[] {
  return (bookings ?? []).map((booking) => booking.id);
}

export function withClosing(closingBalance: unknown, bookings: readonly Booking[] = [purchase, later]): ReadAccount {
  return async () => ({ ...confirmed(bookings, 'session-v2'), closingBalance }) as unknown as ReadResult;
}

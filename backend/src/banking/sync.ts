import {
  LocalStateStore, isAccountKey, isCurrency, isDate, isObservationTime, isSession, stateDigest,
} from './state-store';
import type { BookingEvidence } from './state-store';
import type { BookedBalance, Booking, ReadAccount, ReadResult, ReadWindow } from './fints/types';

export interface SyncedBooking extends Booking {
  readonly id: string;
}

export type SyncResult =
  | {
    readonly kind: 'complete';
    readonly added: number;
    readonly bookings: readonly SyncedBooking[];
    readonly newBookings: readonly SyncedBooking[];
    readonly balance: BookedBalance;
  }
  | { readonly kind: 'actionRequired' }
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'authHalted' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'deliveryFailed' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'recoveryRequired' };

export interface SyncBatch {
  readonly bookings: readonly SyncedBooking[];
  readonly newBookings: readonly SyncedBooking[];
  readonly balance: BookedBalance;
}

export type DeliverBatch = (batch: SyncBatch) => Promise<void> | void;

function isOptionalText(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function isAmount(value: unknown): value is bigint {
  return typeof value === 'bigint' && value.toString().length <= 128;
}

function readBookings(input: readonly Booking[], { from, to }: ReadWindow): Booking[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const bookings: Booking[] = [];
  for (const row of input as readonly Booking[]) {
    if (row?.entryStatus === 'pending') continue;
    if (row?.entryStatus !== 'booked' || !isDate(row.bookingDate) || row.bookingDate < from || row.bookingDate > to ||
        !isDate(row.valueDate) || !isAmount(row.amountMinor) || !isCurrency(row.currency) ||
        !isOptionalText(row.bankReference) || !isOptionalText(row.description)) return undefined;

    const { bookingDate, valueDate, amountMinor, currency, bankReference, description } = row;
    bookings.push({
      bookingDate, valueDate, amountMinor, currency, entryStatus: 'booked',
      ...(bankReference === undefined ? {} : { bankReference }),
      ...(description === undefined ? {} : { description }),
    });
  }
  return bookings;
}

function fingerprintOf(row: Booking): string {
  return stateDigest([
    'booking', row.bookingDate, row.valueDate, row.amountMinor.toString(), row.currency, row.bankReference ?? null, row.description ?? null,
  ]);
}

function collectEvidence(bookings: readonly Booking[]): Map<string, BookingEvidence> {
  const evidence = new Map<string, BookingEvidence>();
  for (const row of bookings) {
    const date = row.bookingDate;
    const reference = row.bankReference ? stateDigest(['reference', row.bankReference]) : null;
    const fingerprint = fingerprintOf(row);
    const count = (evidence.get(fingerprint)?.count ?? 0) + 1;
    evidence.set(fingerprint, { date, fingerprint, reference, count });
  }
  return evidence;
}

function reconcile(previous: readonly BookingEvidence[], bookings: readonly Booking[], { from, to }: ReadWindow):
  { readonly committedCounts: ReadonlyMap<string, number>; readonly rows: readonly BookingEvidence[] } | undefined {
  const current = collectEvidence(bookings);
  const outsideWindow: BookingEvidence[] = [];
  const outsideReferences = new Set<string>();
  const overlapCounts = new Map<string, number>();
  for (const row of previous) {
    if (row.date < from || row.date > to) {
      outsideWindow.push(row);
      if (row.reference !== null) outsideReferences.add(row.reference);
      continue;
    }
    if ((current.get(row.fingerprint)?.count ?? 0) < row.count) return undefined;
    overlapCounts.set(row.fingerprint, row.count);
  }

  for (const row of current.values()) {
    if (row.count > (overlapCounts.get(row.fingerprint) ?? 0) &&
        row.reference !== null && outsideReferences.has(row.reference)) return undefined;
  }
  return { committedCounts: overlapCounts, rows: [...outsideWindow, ...current.values()] };
}

function identify(accountKey: string, bookings: readonly Booking[], committedCounts: ReadonlyMap<string, number>):
  { readonly bookings: readonly SyncedBooking[]; readonly newBookings: readonly SyncedBooking[] } {
  const ordinals = new Map<string, number>();
  const identified: SyncedBooking[] = [];
  const newBookings: SyncedBooking[] = [];
  for (const row of bookings) {
    const fingerprint = fingerprintOf(row);
    const ordinal = (ordinals.get(fingerprint) ?? 0) + 1;
    ordinals.set(fingerprint, ordinal);
    const booking: SyncedBooking = Object.freeze({ ...row, id: stateDigest(['booking-id', accountKey, fingerprint, ordinal]) });
    identified.push(booking);
    if (ordinal > (committedCounts.get(fingerprint) ?? 0)) newBookings.push(booking);
  }
  return { bookings: Object.freeze(identified), newBookings: Object.freeze(newBookings) };
}

export async function syncAccount(
  store: LocalStateStore, window: ReadWindow, reader: ReadAccount, deliver: DeliverBatch,
): Promise<SyncResult> {
  const request = Object.freeze({ accountKey: window.accountKey, from: window.from, to: window.to });
  if (!isAccountKey(request.accountKey) || !isDate(request.from) || !isDate(request.to) || request.from > request.to) {
    return { kind: 'failed' };
  }

  return store.withAccount<SyncResult>(request.accountKey, async ({ state, commit }) => {
    if (state.authHalted) return { kind: 'authHalted' };
    const previousThrough = state.committed?.through;
    if (previousThrough && request.to > previousThrough && request.from > previousThrough) return { kind: 'incomplete' };
    let result: ReadResult;
    try {
      result = await reader(request, state.session ?? undefined);
    } catch {
      return { kind: 'failed' };
    }
    switch (result.kind) {
      case 'actionRequired':
      case 'incomplete':
        return { kind: result.kind };
      case 'failed':
        if (result.authRejected === true) {
          await commit({ ...state, authHalted: true });
          return { kind: 'authHalted' };
        }
        return { kind: 'failed' };
      case 'complete': {
        if (!isSession(result.session) || result.balance?.kind !== 'booked' || !isAmount(result.balance.amountMinor) ||
            !isCurrency(result.balance.currency) || !isObservationTime(result.balance.observedAt) ||
            request.to > result.balance.observedAt.slice(0, 10)) return { kind: 'incomplete' };
        const bookings = readBookings(result.bookings, request);
        if (!bookings) return { kind: 'incomplete' };

        const reconciliation = reconcile(state.committed?.rows ?? [], bookings, request);
        if (!reconciliation) return { kind: 'ambiguous' };
        const { committedCounts, rows } = reconciliation;
        const { from, to } = request;
        const { amountMinor, currency, observedAt } = result.balance;
        const balance: BookedBalance = Object.freeze({ kind: 'booked', amountMinor, currency, observedAt });
        const batch: SyncBatch = Object.freeze({ ...identify(request.accountKey, bookings, committedCounts), balance });
        try {
          await deliver(batch);
        } catch {
          return { kind: 'deliveryFailed' };
        }
        await commit({
          authHalted: false,
          session: result.session,
          committed: {
            window: { from, to }, through: previousThrough && previousThrough > to ? previousThrough : to, rows,
            balance: { amountMinor: amountMinor.toString(), currency, observedAt },
          },
        });
        return { kind: 'complete', added: batch.newBookings.length, ...batch };
      }
      default:
        return { kind: 'failed' };
    }
  });
}

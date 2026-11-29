import {
  LocalStateStore, isAccountKey, isCurrency, isDate, isObservationTime, isSession, stateDigest,
} from './state-store';
import type { BookingEvidence, BookingOccurrence } from './state-store';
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

function bookingKey(row: Booking): string {
  return stateDigest(['booking', row.bookingDate, row.valueDate, row.amountMinor.toString(), row.currency]);
}

interface CurrentOccurrence {
  readonly booking: Booking;
  readonly key: string;
  readonly evidence: BookingOccurrence;
  ordinal: number;
}

function assignOrdinals(committed: readonly BookingOccurrence[], current: readonly CurrentOccurrence[]): void {
  const byText = new Map<string, CurrentOccurrence[]>();
  for (const row of current) {
    const matches = byText.get(row.evidence.text);
    if (matches) matches.push(row);
    else byText.set(row.evidence.text, [row]);
  }
  for (const matches of byText.values()) matches.reverse();

  const vacant: number[] = [];
  committed.forEach(({ text }, index) => {
    const match = byText.get(text)?.pop();
    if (match) match.ordinal = index + 1;
    else vacant.push(index + 1);
  });
  vacant.reverse();

  let next = committed.length + 1;
  for (const row of current) {
    if (row.ordinal === 0) row.ordinal = vacant.pop() ?? next++;
  }
}

interface Reconciliation extends Omit<SyncBatch, 'balance'> {
  readonly rows: readonly BookingEvidence[];
}

function reconcile(previous: readonly BookingEvidence[], bookings: readonly Booking[], { accountKey, from, to }: ReadWindow):
  Reconciliation | undefined {
  const groups = new Map<string, { date: string; current: CurrentOccurrence[] }>();
  const current = bookings.map((booking): CurrentOccurrence => {
    const { bookingDate, bankReference, description } = booking;
    const key = bookingKey(booking);
    const row = {
      booking, key, ordinal: 0,
      evidence: {
        text: stateDigest(['text', bankReference ?? null, description ?? null]),
        reference: bankReference ? stateDigest(['reference', bankReference]) : null,
      },
    };
    const group = groups.get(key);
    if (group) group.current.push(row);
    else groups.set(key, { date: bookingDate, current: [row] });
    return row;
  });

  const rows: BookingEvidence[] = [];
  const outsideReferences = new Set<string>();
  const overlap = new Map<string, readonly BookingOccurrence[]>();
  for (const row of previous) {
    if (row.date < from || row.date > to) {
      rows.push(row);
      for (const { reference } of row.occurrences) {
        if (reference !== null) outsideReferences.add(reference);
      }
      continue;
    }
    if ((groups.get(row.key)?.current.length ?? 0) < row.occurrences.length) return undefined;
    overlap.set(row.key, row.occurrences);
  }

  for (const [key, group] of groups) {
    const committed = overlap.get(key) ?? [];
    assignOrdinals(committed, group.current);
    const occurrences: BookingOccurrence[] = [];
    for (const { ordinal, evidence } of group.current) {
      if (ordinal > committed.length && evidence.reference !== null && outsideReferences.has(evidence.reference)) return undefined;
      occurrences[ordinal - 1] = evidence;
    }
    rows.push({ date: group.date, key, occurrences });
  }

  const identified: SyncedBooking[] = [];
  const newBookings: SyncedBooking[] = [];
  for (const { booking, key, ordinal } of current) {
    const identifiedBooking = Object.freeze({ ...booking, id: stateDigest(['booking-id', accountKey, key, ordinal]) });
    identified.push(identifiedBooking);
    if (ordinal > (overlap.get(key)?.length ?? 0)) newBookings.push(identifiedBooking);
  }
  return { rows, bookings: Object.freeze(identified), newBookings: Object.freeze(newBookings) };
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
        const { bookings: identified, newBookings, rows } = reconciliation;
        const { from, to } = request;
        const { amountMinor, currency, observedAt } = result.balance;
        const balance: BookedBalance = Object.freeze({ kind: 'booked', amountMinor, currency, observedAt });
        const batch: SyncBatch = Object.freeze({ bookings: identified, newBookings, balance });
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

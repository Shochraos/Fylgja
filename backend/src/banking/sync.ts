import {
  LocalStateStore, isAccountKey, isCurrency, isDate, isObservationTime, isSession, stateDigest,
} from './state-store';
import type { BookingEvidence } from './state-store';
import type { BookedBalance, Booking, ReadAccount, ReadWindow } from './fints/types';

export type SyncResult =
  | { readonly kind: 'complete'; readonly added: number; readonly bookings: readonly Booking[]; readonly balance: BookedBalance }
  | { readonly kind: 'actionRequired' }
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'authHalted' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'busy' };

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

function collectEvidence(bookings: readonly Booking[]): Map<string, BookingEvidence> {
  const evidence = new Map<string, BookingEvidence>();
  for (const row of bookings) {
    const date = row.bookingDate;
    const reference = row.bankReference ? stateDigest(['reference', row.bankReference]) : null;
    const fingerprint = stateDigest([
      'booking', date, row.valueDate, row.amountMinor.toString(), row.currency, row.bankReference ?? null, row.description ?? null,
    ]);
    const count = (evidence.get(fingerprint)?.count ?? 0) + 1;
    evidence.set(fingerprint, { date, fingerprint, reference, count });
  }
  return evidence;
}

function reconcile(previous: readonly BookingEvidence[], bookings: readonly Booking[], { from, to }: ReadWindow):
  { readonly added: number; readonly rows: readonly BookingEvidence[] } | undefined {
  const current = collectEvidence(bookings);
  const outsideWindow: BookingEvidence[] = [];
  const outsideReferences = new Set<string>();
  const overlapCounts = new Map<string, number>();
  let matched = 0;
  for (const row of previous) {
    if (row.date < from || row.date > to) {
      outsideWindow.push(row);
      if (row.reference !== null) outsideReferences.add(row.reference);
      continue;
    }
    if ((current.get(row.fingerprint)?.count ?? 0) < row.count) return undefined;
    overlapCounts.set(row.fingerprint, row.count);
    matched += row.count;
  }

  for (const row of current.values()) {
    if (row.count > (overlapCounts.get(row.fingerprint) ?? 0) &&
        row.reference !== null && outsideReferences.has(row.reference)) return undefined;
  }
  return { added: bookings.length - matched, rows: [...outsideWindow, ...current.values()] };
}

export async function syncAccount(store: LocalStateStore, window: ReadWindow, reader: ReadAccount): Promise<SyncResult> {
  const request = Object.freeze({ accountKey: window.accountKey, from: window.from, to: window.to });
  if (!isAccountKey(request.accountKey) || !isDate(request.from) || !isDate(request.to) || request.from > request.to) {
    return { kind: 'failed' };
  }

  return store.withAccount<SyncResult>(request.accountKey, async ({ state, commit }) => {
    if (state.authHalted) return { kind: 'authHalted' };
    const previousThrough = state.committed?.through;
    if (previousThrough && request.to > previousThrough && request.from > previousThrough) return { kind: 'incomplete' };
    const result = await reader(request, state.session ?? undefined);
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
        const { added, rows } = reconciliation;
        const { from, to } = request;
        const { amountMinor, currency, observedAt } = result.balance;
        const balance: BookedBalance = { kind: 'booked', amountMinor, currency, observedAt };
        await commit({
          authHalted: false,
          session: result.session,
          committed: {
            window: { from, to }, through: previousThrough && previousThrough > to ? previousThrough : to, rows,
            balance: { amountMinor: amountMinor.toString(), currency, observedAt },
          },
        });
        return { kind: 'complete', added, bookings, balance };
      }
      default:
        return { kind: 'failed' };
    }
  });
}

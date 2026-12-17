import type { AccountState, AccountStore, BookingEvidence, BookingOccurrence, Delivery, StoredBooking } from './account-store';
import { bookingEvidence, bookingId, bookingMatchKey } from './booking-identity';
import { haltsAuthentication } from './fints/auth-halt-reasons';
import { isRecord, isUnknownArray } from './fints/checks';
import type {
  BookedBalance,
  Booking,
  ClosingBalance,
  FailureReason,
  PendingEntry,
  ReadAccount,
  ReadResult,
  ReadWindow,
} from './fints/types';
import { isFailureReason } from './fints/types';
import { isAccountKey, isCurrency, isDate, isObservationTime, isOptionalDate, isSession } from './state-values';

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
      readonly pending: readonly PendingEntry[];
      readonly closingBalance: ClosingBalance;
    }
  | { readonly kind: 'actionRequired'; readonly reason: FailureReason }
  | { readonly kind: 'incomplete'; readonly reason: FailureReason }
  | { readonly kind: 'failed'; readonly reason: FailureReason }
  | { readonly kind: 'authHalted'; readonly reason?: 'loginRejected' | 'initializationRefused' | 'loginReplyUnreadable' }
  | { readonly kind: 'ambiguous'; readonly reason: FailureReason }
  | { readonly kind: 'deliveryFailed'; readonly reason: FailureReason }
  | { readonly kind: 'busy' }
  | { readonly kind: 'recoveryRequired'; readonly reason: FailureReason };

function isOptionalText(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function isAmount(value: unknown): value is bigint {
  return typeof value === 'bigint' && value.toString().length <= 128;
}

function readBookings(input: unknown, { from, to }: ReadWindow): Booking[] | undefined {
  if (!isUnknownArray(input)) return;
  const bookings: Booking[] = [];
  for (const row of input) {
    if (!isRecord(row)) return;
    if (row.entryStatus !== 'booked') return;
    const { bookingDate, valueDate, amountMinor, currency, bankReference, description, counterparty } = row;
    if (!isDate(bookingDate) || bookingDate < from || bookingDate > to || !isDate(valueDate)) return;
    if (!isAmount(amountMinor) || !isCurrency(currency)) return;
    if (!isOptionalText(bankReference) || !isOptionalText(description) || !isOptionalText(counterparty)) return;
    bookings.push({
      bookingDate,
      valueDate,
      amountMinor,
      currency,
      entryStatus: 'booked',
      ...(bankReference === undefined ? {} : { bankReference }),
      ...(description === undefined ? {} : { description }),
      ...(counterparty === undefined ? {} : { counterparty }),
    });
  }
  return bookings;
}

function readPending(input: unknown): readonly PendingEntry[] | undefined {
  if (!isUnknownArray(input)) return;
  const pending: PendingEntry[] = [];
  for (const entry of input) {
    if (!isRecord(entry)) return;
    const { amountMinor, currency, bookingDate, valueDate, bankReference, description } = entry;
    if (!isAmount(amountMinor) || !isCurrency(currency)) return;
    if (!isOptionalDate(bookingDate) || !isOptionalDate(valueDate) || (bookingDate === undefined && valueDate === undefined)) return;
    if (!isOptionalText(bankReference) || !isOptionalText(description)) return;
    pending.push(
      Object.freeze({
        amountMinor,
        currency,
        ...(bookingDate === undefined ? {} : { bookingDate }),
        ...(valueDate === undefined ? {} : { valueDate }),
        ...(bankReference === undefined ? {} : { bankReference }),
        ...(description === undefined ? {} : { description }),
      }),
    );
  }
  return Object.freeze(pending);
}

function readBalance(input: unknown, end: string): BookedBalance | undefined {
  if (!isRecord(input) || input.kind !== 'booked') return;
  const { amountMinor, currency, observedAt } = input;
  if (!isAmount(amountMinor) || !isCurrency(currency)) return;
  if (!isObservationTime(observedAt) || end > observedAt.slice(0, 10)) return;
  return Object.freeze({ kind: 'booked', amountMinor, currency, observedAt: new Date(observedAt).toISOString() });
}

function readClosingBalance(input: unknown, end: string, balance: BookedBalance): ClosingBalance | undefined {
  if (!isRecord(input)) return;
  const { day, amountMinor, currency } = input;
  if (!isDate(day) || day !== end || !isAmount(amountMinor) || !isCurrency(currency) || currency !== balance.currency) return;
  return Object.freeze({ day, amountMinor, currency });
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

interface Reconciliation {
  readonly rows: readonly BookingEvidence[];
  readonly bookings: readonly SyncedBooking[];
  readonly newBookings: readonly SyncedBooking[];
  readonly stored: readonly StoredBooking[];
}

function reconcile(
  previous: readonly BookingEvidence[],
  bookings: readonly Booking[],
  { accountKey, from, to }: ReadWindow,
): Reconciliation | Extract<SyncResult, { kind: 'ambiguous' }> {
  const groups = new Map<string, { date: string; current: CurrentOccurrence[] }>();
  const current = bookings.map((booking): CurrentOccurrence => {
    const key = bookingMatchKey(booking);
    const row = { booking, key, ordinal: 0, evidence: bookingEvidence(booking) };
    const group = groups.get(key);
    if (group) group.current.push(row);
    else groups.set(key, { date: booking.bookingDate, current: [row] });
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
    if ((groups.get(row.key)?.current.length ?? 0) < row.occurrences.length)
      return { kind: 'ambiguous', reason: 'committedBookingMissing' };
    overlap.set(row.key, row.occurrences);
  }

  for (const [key, group] of groups) {
    const committed = overlap.get(key) ?? [];
    assignOrdinals(committed, group.current);
    const occurrences: BookingOccurrence[] = [];
    for (const { ordinal, evidence } of group.current) {
      if (ordinal > committed.length && evidence.reference !== null && outsideReferences.has(evidence.reference)) {
        return { kind: 'ambiguous', reason: 'referenceReused' };
      }
      occurrences[ordinal - 1] = evidence;
    }
    rows.push({ date: group.date, key, occurrences });
  }

  const identified: SyncedBooking[] = [];
  const newBookings: SyncedBooking[] = [];
  const stored: StoredBooking[] = [];
  for (const { booking, key, ordinal, evidence } of current) {
    const identifiedBooking = Object.freeze({ ...booking, id: bookingId(accountKey, key, ordinal) });
    identified.push(identifiedBooking);
    if (ordinal > (overlap.get(key)?.length ?? 0)) newBookings.push(identifiedBooking);
    stored.push(
      Object.freeze({
        ...identifiedBooking,
        matchKey: key,
        occurrence: ordinal,
        textDigest: evidence.text,
        referenceDigest: evidence.reference,
      }),
    );
  }
  return { rows, bookings: Object.freeze(identified), newBookings: Object.freeze(newBookings), stored: Object.freeze(stored) };
}

type DecodedReadResult =
  | Extract<ReadResult, { kind: 'complete' }>
  | Extract<SyncResult, { kind: 'actionRequired' | 'incomplete' | 'failed' | 'authHalted' }>;

function decodeReadResult(result: unknown, request: ReadWindow): DecodedReadResult {
  const invalidRead = { kind: 'failed', reason: 'readResultInvalid' } satisfies SyncResult;
  try {
    if (!isRecord(result)) return invalidRead;
    const kind = result.kind;
    switch (kind) {
      case 'actionRequired':
      case 'incomplete': {
        const reason = result.reason;
        if (!isFailureReason(reason)) return invalidRead;
        return kind === 'actionRequired' ? { kind: 'actionRequired', reason } : { kind: 'incomplete', reason };
      }
      case 'failed': {
        const { authRejected, reason } = result;
        if (typeof authRejected !== 'boolean' || !isFailureReason(reason)) return invalidRead;
        if (authRejected) {
          if (!haltsAuthentication(reason)) return invalidRead;
          return { kind: 'authHalted', reason };
        }
        return { kind: 'failed', reason };
      }
      case 'complete': {
        const invalidComplete = { kind: 'incomplete', reason: 'readResultInvalid' } satisfies SyncResult;
        const { session } = result;
        if (!isSession(session)) return invalidComplete;
        const balance = readBalance(result.balance, request.to);
        if (!balance) return invalidComplete;
        const closingBalance = readClosingBalance(result.closingBalance, request.to, balance);
        if (!closingBalance) return invalidComplete;
        const bookings = readBookings(result.bookings, request);
        if (!bookings) return invalidComplete;
        const pending = readPending(result.pending);
        if (!pending) return invalidComplete;

        return { kind: 'complete', session, balance, closingBalance, bookings, pending };
      }
      default:
        return invalidRead;
    }
  } catch {
    return invalidRead;
  }
}

function nextState(
  previous: AccountState,
  request: ReadWindow,
  session: string,
  rows: readonly BookingEvidence[],
  balance: BookedBalance,
): AccountState {
  const previousThrough = previous.committed?.through;
  const { from, to } = request;
  return {
    authHalted: false,
    session,
    committed: {
      window: { from, to },
      through: previousThrough && previousThrough > to ? previousThrough : to,
      rows,
      balance: { amountMinor: balance.amountMinor.toString(), currency: balance.currency, observedAt: balance.observedAt },
    },
  };
}

export async function syncAccount(store: AccountStore, window: ReadWindow, reader: ReadAccount): Promise<SyncResult> {
  let request: ReadWindow;
  try {
    request = Object.freeze({ accountKey: window.accountKey, from: window.from, to: window.to });
  } catch {
    return { kind: 'failed', reason: 'invalidWindow' };
  }
  const validDates = isDate(request.from) && isDate(request.to) && request.from <= request.to;
  if (!isAccountKey(request.accountKey) || !validDates) return { kind: 'failed', reason: 'invalidWindow' };

  return store.withAccount<SyncResult>(request.accountKey, { from: request.from, to: request.to }, async ({ state, commit }) => {
    if (state.authHalted) return { kind: 'authHalted' };
    const previousThrough = state.committed?.through;
    if (previousThrough && request.from > previousThrough) return { kind: 'incomplete', reason: 'windowSkipsCheckpoint' };
    let result: unknown;
    try {
      result = await reader(request, state.session ?? undefined);
    } catch {
      return { kind: 'failed', reason: 'readerThrew' };
    }
    const decoded = decodeReadResult(result, request);
    if (decoded.kind === 'authHalted') {
      await commit({ ...state, authHalted: true });
      return decoded;
    }
    if (decoded.kind !== 'complete') return decoded;
    const { session, balance, closingBalance, bookings, pending } = decoded;

    const reconciliation = reconcile(state.committed?.rows ?? [], bookings, request);
    if ('kind' in reconciliation) return reconciliation;
    const { bookings: identified, newBookings, rows, stored } = reconciliation;
    const delivery: Delivery = Object.freeze({ bookings: stored, balance, added: newBookings.length, pending, closingBalance });
    try {
      await commit(nextState(state, request, session, rows, balance), delivery);
    } catch {
      return { kind: 'deliveryFailed', reason: 'deliveryFailed' };
    }
    return { kind: 'complete', added: newBookings.length, bookings: identified, newBookings, balance, pending, closingBalance };
  });
}

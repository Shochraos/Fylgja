import type {
  AccountFailure,
  AccountState,
  AccountStore,
  BookingEvidence,
  BookingOccurrence,
  CommittedState,
  StoredBooking,
} from '../banking/account-store';
import { bookingEvidence, bookingId, bookingMatchKey } from '../banking/booking-identity';
import { isRecord, isUnknownArray } from '../banking/fints/checks';
import type { BookedBalance, Booking } from '../banking/fints/types';
import { isAccountKey, isCurrency, isDate, isObservationTime } from '../banking/state-values';

export type ImportResult =
  | { readonly kind: 'imported'; readonly added: number; readonly kept: number }
  | { readonly kind: 'refused'; readonly reason: 'importInvalid' | 'accountKeyMismatch' };

interface ImportFile {
  readonly accountKey: string;
  readonly balance: BookedBalance;
  readonly bookings: readonly StoredBooking[];
}

type FileBooking = Booking & { readonly id: string };

const invalid = { kind: 'refused', reason: 'importInvalid' } as const;
const minorUnits = /^(?:0|-?[1-9][0-9]*)$/;
const balanceKeys = ['amountMinor', 'currency', 'observedAt'];
const bookingKeys = ['id', 'bookingDate', 'valueDate', 'amountMinor', 'currency', 'bankReference', 'description'];
const requiredBookingKeys = ['id', 'bookingDate', 'valueDate', 'amountMinor', 'currency'];
const documentKeys = ['version', 'accountKey', 'balance', 'bookings'];

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[], required: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key)) && required.every((key) => Object.hasOwn(value, key));
}

function readAmount(value: unknown): bigint | undefined {
  return typeof value === 'string' && value.length <= 128 && minorUnits.test(value) ? BigInt(value) : undefined;
}

function readBalance(value: unknown): BookedBalance | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, balanceKeys, balanceKeys)) return;
  const { currency, observedAt } = value;
  const amountMinor = readAmount(value.amountMinor);
  if (amountMinor === undefined || !isCurrency(currency) || !isObservationTime(observedAt)) return;
  return { kind: 'booked', amountMinor, currency, observedAt: new Date(observedAt).toISOString() };
}

function readBooking(value: unknown): FileBooking | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, bookingKeys, requiredBookingKeys)) return;
  const { id, bookingDate, valueDate, currency, bankReference, description } = value;
  const amountMinor = readAmount(value.amountMinor);
  if (typeof id !== 'string' || !isDate(bookingDate) || !isDate(valueDate) || amountMinor === undefined || !isCurrency(currency)) return;
  if ((bankReference !== undefined && typeof bankReference !== 'string') || (description !== undefined && typeof description !== 'string'))
    return;
  return {
    id,
    bookingDate,
    valueDate,
    amountMinor,
    currency,
    entryStatus: 'booked',
    ...(bankReference === undefined ? {} : { bankReference }),
    ...(description === undefined ? {} : { description }),
  };
}

function identify(accountKey: string, rows: readonly FileBooking[]): StoredBooking[] | undefined {
  const keyed = rows.map((row) => ({ row, matchKey: bookingMatchKey(row) }));
  const sizes = new Map<string, number>();
  for (const { matchKey } of keyed) sizes.set(matchKey, (sizes.get(matchKey) ?? 0) + 1);
  const stored: StoredBooking[] = [];
  for (const { row, matchKey } of keyed) {
    const size = sizes.get(matchKey) ?? 0;
    const occurrence = Array.from({ length: size }, (_, index) => index + 1).find((n) => bookingId(accountKey, matchKey, n) === row.id);
    if (occurrence === undefined) return;
    const { text, reference } = bookingEvidence(row);
    stored.push(Object.freeze({ ...row, matchKey, occurrence, textDigest: text, referenceDigest: reference }));
  }
  return stored;
}

function parseImportFile(text: string): ImportFile | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return;
  }
  if (!isRecord(value) || !hasOnlyKeys(value, documentKeys, documentKeys) || value.version !== 1) return;
  const { accountKey } = value;
  const balance = readBalance(value.balance);
  if (!isAccountKey(accountKey) || balance === undefined || !isUnknownArray(value.bookings) || value.bookings.length === 0) return;
  const rows = value.bookings.map(readBooking);
  if (!rows.every((row) => row !== undefined) || new Set(rows.map((row) => row.id)).size !== rows.length) return;
  const bookings = identify(accountKey, rows);
  return bookings === undefined ? undefined : { accountKey, balance, bookings };
}

function mergeRows(previous: readonly BookingEvidence[], bookings: readonly StoredBooking[]): { rows: BookingEvidence[]; added: number } {
  const known = new Map(previous.map((row) => [row.key, row.occurrences.length]));
  const groups = new Map(previous.map((row) => [row.key, { date: row.date, key: row.key, occurrences: [...row.occurrences] }]));
  let added = 0;
  for (const booking of bookings) {
    const group = groups.get(booking.matchKey) ?? {
      date: booking.bookingDate,
      key: booking.matchKey,
      occurrences: [] as BookingOccurrence[],
    };
    groups.set(booking.matchKey, group);
    group.occurrences[booking.occurrence - 1] = { text: booking.textDigest, reference: booking.referenceDigest };
    if (booking.occurrence > (known.get(booking.matchKey) ?? 0)) added += 1;
  }
  return { rows: [...groups.values()], added };
}

function bookingRange(bookings: readonly StoredBooking[]): { from: string; to: string } {
  const dates = bookings.map((booking) => booking.bookingDate).sort();
  return { from: dates[0] ?? '', to: dates.at(-1) ?? '' };
}

function nextCommitted(state: AccountState, file: ImportFile, rows: BookingEvidence[]): CommittedState | undefined {
  const range = bookingRange(file.bookings);
  const current = state.committed;
  if (current !== null && range.to > current.through) return;
  const { amountMinor, currency, observedAt } = file.balance;
  return {
    window: current?.window ?? range,
    through: current?.through ?? range.to,
    rows,
    balance: { amountMinor: amountMinor.toString(), currency, observedAt },
  };
}

export async function importBookings(store: AccountStore, text: string): Promise<ImportResult | AccountFailure> {
  const file = parseImportFile(text);
  if (file === undefined) return invalid;
  const result = await store.withAccount<ImportResult>(file.accountKey, bookingRange(file.bookings), async ({ state, commit }) => {
    const { rows, added } = mergeRows(state.committed?.rows ?? [], file.bookings);
    const committed = nextCommitted(state, file, rows);
    if (committed === undefined) return invalid;
    await commit({ ...state, committed }, { bookings: file.bookings, balance: file.balance, added });
    return { kind: 'imported', added, kept: file.bookings.length - added };
  });
  if (result.kind === 'failed' && result.reason === 'accountKeyMismatch') return { kind: 'refused', reason: 'accountKeyMismatch' };
  return result;
}

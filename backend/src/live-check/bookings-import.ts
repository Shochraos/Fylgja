import type {
  AccountFailure,
  AccountStore,
  AccountTransaction,
  BookingEvidence,
  BookingOccurrence,
  CommittedState,
  DateRange,
  StoredBooking,
} from '../banking/account-store';
import { bookingEvidence, bookingId, bookingMatchKey } from '../banking/booking-identity';
import { isRecord, isUnknownArray } from '../banking/fints/checks';
import { ingCurrency } from '../banking/fints/ing-reader';
import type { BookedBalance, Booking } from '../banking/fints/types';
import { isAccountKey, isDate, isObservationTime } from '../banking/state-values';

export type ImportRefusal = 'importInvalid' | 'importConflict' | 'importRejected' | 'accountKeyMismatch';

export type ImportResult =
  | { readonly kind: 'imported'; readonly added: number; readonly kept: number; readonly through: string }
  | { readonly kind: 'refused'; readonly reason: ImportRefusal };

interface RowPlan {
  readonly rows: BookingEvidence[];
  readonly fresh: readonly StoredBooking[];
}

export interface BookingsFile {
  readonly accountKey: string;
  readonly balance: BookedBalance;
  readonly bookings: readonly StoredBooking[];
}

type FileBooking = Booking & { readonly id: string };

const invalid = { kind: 'refused', reason: 'importInvalid' } as const;
const conflict = { kind: 'refused', reason: 'importConflict' } as const;
const rejected = { kind: 'refused', reason: 'importRejected' } as const;
const minorUnits = /^(?:0|-?[1-9][0-9]*)$/;
const largestAmount = 2n ** 63n - 1n;
const smallestAmount = -(2n ** 63n);
const balanceKeys = ['amountMinor', 'currency', 'observedAt'];
const bookingKeys = ['id', 'bookingDate', 'valueDate', 'amountMinor', 'currency', 'bankReference', 'description'];
const requiredBookingKeys = ['id', 'bookingDate', 'valueDate', 'amountMinor', 'currency'];
const documentKeys = ['version', 'accountKey', 'balance', 'bookings'];

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[], required: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key)) && required.every((key) => Object.hasOwn(value, key));
}

function readAmount(value: unknown): bigint | undefined {
  if (typeof value !== 'string' || value.length > 20 || !minorUnits.test(value)) return;
  const amount = BigInt(value);
  return amount >= smallestAmount && amount <= largestAmount ? amount : undefined;
}

function isImportCurrency(value: unknown): value is string {
  return value === ingCurrency;
}

function isOptionalText(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && !value.includes('\u0000'));
}

function readBalance(value: unknown): BookedBalance | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, balanceKeys, balanceKeys)) return;
  const { currency, observedAt } = value;
  const amountMinor = readAmount(value.amountMinor);
  if (amountMinor === undefined || !isImportCurrency(currency) || !isObservationTime(observedAt)) return;
  return { kind: 'booked', amountMinor, currency, observedAt: new Date(observedAt).toISOString() };
}

function readBooking(value: unknown): FileBooking | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, bookingKeys, requiredBookingKeys)) return;
  const { id, bookingDate, valueDate, currency, bankReference, description } = value;
  const amountMinor = readAmount(value.amountMinor);
  if (typeof id !== 'string' || !isDate(bookingDate) || !isDate(valueDate) || amountMinor === undefined || !isImportCurrency(currency))
    return;
  if (!isOptionalText(bankReference) || !isOptionalText(description)) return;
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

export function parseBookingsFile(text: string): BookingsFile | undefined {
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

function planRows(previous: readonly BookingEvidence[], bookings: readonly StoredBooking[]): RowPlan | 'importConflict' {
  const known = new Map(previous.map((row) => [row.key, row.occurrences]));
  const groups = new Map(previous.map((row) => [row.key, { date: row.date, key: row.key, occurrences: [...row.occurrences] }]));
  const fresh: StoredBooking[] = [];
  for (const booking of bookings) {
    const saved = known.get(booking.matchKey)?.[booking.occurrence - 1];
    if (saved !== undefined) {
      if (saved.text !== booking.textDigest || saved.reference !== booking.referenceDigest) return 'importConflict';
      continue;
    }
    const group = groups.get(booking.matchKey) ?? {
      date: booking.bookingDate,
      key: booking.matchKey,
      occurrences: [] as BookingOccurrence[],
    };
    groups.set(booking.matchKey, group);
    group.occurrences[booking.occurrence - 1] = { text: booking.textDigest, reference: booking.referenceDigest };
    fresh.push(booking);
  }
  return { rows: [...groups.values()], fresh };
}

function bookingRange(bookings: readonly StoredBooking[]): DateRange {
  const dates = bookings.map((booking) => booking.bookingDate).sort();
  return { from: dates[0] ?? '', to: dates.at(-1) ?? '' };
}

interface BalanceChoice {
  readonly evidence: CommittedState['balance'];
  readonly deliver?: BookedBalance;
}

function chooseBalance(current: CommittedState | null, balance: BookedBalance): BalanceChoice {
  if (current !== null && balance.observedAt <= current.balance.observedAt) return { evidence: current.balance };
  const { amountMinor, currency, observedAt } = balance;
  return { evidence: { amountMinor: amountMinor.toString(), currency, observedAt }, deliver: balance };
}

async function applyImport(file: BookingsFile, { state, commit }: AccountTransaction): Promise<ImportResult> {
  const range = bookingRange(file.bookings);
  const current = state.committed;
  if (current !== null && range.to > current.through) return invalid;
  const plan = planRows(current?.rows ?? [], file.bookings);
  if (plan === 'importConflict') return conflict;
  const balance = chooseBalance(current, file.balance);
  const kept = file.bookings.length - plan.fresh.length;
  const through = current?.through ?? range.to;
  if (plan.fresh.length === 0 && balance.deliver === undefined) return { kind: 'imported', added: 0, kept, through };
  const committed = { window: current?.window ?? range, through, rows: plan.rows, balance: balance.evidence };
  const delivery = {
    bookings: plan.fresh,
    added: plan.fresh.length,
    ...(balance.deliver === undefined ? {} : { balance: balance.deliver }),
  };
  try {
    await commit({ ...state, committed }, delivery);
  } catch {
    return rejected;
  }
  return { kind: 'imported', added: plan.fresh.length, kept, through };
}

export async function importBookingsFile(store: AccountStore, file: BookingsFile): Promise<ImportResult | AccountFailure> {
  const result = await store.withAccount<ImportResult>(file.accountKey, bookingRange(file.bookings), (tx) => applyImport(file, tx));
  if (result.kind === 'failed' && result.reason === 'accountKeyMismatch') return { kind: 'refused', reason: 'accountKeyMismatch' };
  return result;
}

export async function importBookings(store: AccountStore, text: string): Promise<ImportResult | AccountFailure> {
  const file = parseBookingsFile(text);
  return file === undefined ? invalid : importBookingsFile(store, file);
}

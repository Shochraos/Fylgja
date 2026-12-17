import type {
  AccountState,
  BookingEvidence,
  BookingOccurrence,
  CommittedState,
  DateRange,
  Delivery,
  LoginState,
  StoredBooking,
} from './account-store';
import { isRecord, isUnknownArray, ValidationError } from './fints/checks';
import { type BookedBalance, type ClosingBalance, type FailureReason, isFailureReason, type PendingEntry } from './fints/types';
import { isAccountKey, isCurrency, isDate, isObservationTime, isOptionalDate, isSession, stateDigest } from './state-values';

export interface StoreAccount {
  readonly accountKey: string;
  readonly bankCode: string;
  readonly iban: string;
  readonly currency: string;
}

export interface StoredEvidence {
  readonly date: string;
  readonly key: string;
  readonly occurrence: number;
  readonly text: string;
  readonly reference: string | null;
}

export type BookedStoredBooking = StoredBooking & { readonly entryStatus: 'booked' };
export type CheckedDelivery = Omit<Delivery, 'bookings'> & { readonly bookings: readonly BookedStoredBooking[] };

const digestPattern = /^[0-9a-f]{64}$/;
const storeReasons: readonly FailureReason[] = [
  'stateUnreadable',
  'stateWriteFailed',
  'accountKeyMismatch',
  'sessionUnreadable',
  'sessionFormatUnknown',
];

export function storeFailureReason(error: unknown, fallback: FailureReason): FailureReason {
  return error instanceof ValidationError && storeReasons.includes(error.reason) ? error.reason : fallback;
}

export function resultReason(value: unknown): FailureReason | null {
  return isRecord(value) && isFailureReason(value.reason) ? value.reason : null;
}

export function isDigest(value: unknown): value is string {
  return typeof value === 'string' && digestPattern.test(value);
}

function isOptionalText(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

export function isWindow(window: DateRange | null): boolean {
  return window === null || (isRecord(window) && isDate(window.from) && isDate(window.to) && window.from <= window.to);
}

export function isProfile({ accountKey, bankCode, iban, currency }: StoreAccount): boolean {
  return isAccountKey(accountKey) && /^\d{8}$/.test(bankCode) && /^[A-Z]{2}\d{2}[A-Z0-9]{1,30}$/.test(iban) && isCurrency(currency);
}

export interface LoginIdentity {
  readonly loginKey: string;
  readonly bankCode: string;
  readonly existing?: true;
}

export interface LoginProfile {
  readonly valid: boolean;
  readonly loginKey: string;
  readonly bankCode: string;
  readonly existing: boolean;
  readonly accounts: readonly StoreAccount[];
}

const bankCodePattern = /^\d{8}$/;

export function loginProfile(configured: StoreAccount | readonly StoreAccount[], login?: LoginIdentity): LoginProfile {
  const list: readonly StoreAccount[] = Array.isArray(configured) ? configured : [configured as StoreAccount];
  const accounts = Object.freeze(list.map((account) => Object.freeze({ ...account })));
  const defaultCode = accounts[0]?.bankCode ?? '';
  const loginKey = login?.loginKey ?? defaultCode;
  const bankCode = login?.bankCode ?? defaultCode;
  const valid =
    isAccountKey(loginKey) &&
    bankCodePattern.test(bankCode) &&
    accounts.every(isProfile) &&
    new Set(accounts.map((account) => account.accountKey)).size === accounts.length &&
    accounts.every((account) => account.bankCode === bankCode);
  return Object.freeze({ valid, loginKey, bankCode, existing: login?.existing === true, accounts });
}

export function isLoginState(next: LoginState): boolean {
  return isRecord(next) && typeof next.authHalted === 'boolean' && (next.session === null || isSession(next.session));
}

export function sameLoginState(a: LoginState, b: LoginState): boolean {
  return a.authHalted === b.authHalted && a.session === b.session;
}

export function isNextState(next: AccountState): boolean {
  if (!isRecord(next) || !isLoginState(next)) return false;
  const committed = next.committed;
  if (committed === null) return true;
  if (!isRecord(committed) || !isRecord(committed.window) || !isUnknownArray(committed.rows) || !isRecord(committed.balance)) return false;
  const { window, through } = committed;
  return isDate(window.from) && isDate(window.to) && isDate(through) && window.from <= window.to && window.to <= through;
}

function isStoredBooking(booking: StoredBooking, currency: string): booking is BookedStoredBooking {
  return (
    isRecord(booking) &&
    isDigest(booking.id) &&
    isDate(booking.bookingDate) &&
    isDate(booking.valueDate) &&
    typeof booking.amountMinor === 'bigint' &&
    isCurrency(booking.currency) &&
    booking.currency === currency &&
    booking.entryStatus === 'booked' &&
    isOptionalText(booking.description) &&
    isOptionalText(booking.bankReference) &&
    isOptionalText(booking.counterparty) &&
    isDigest(booking.matchKey) &&
    Number.isSafeInteger(booking.occurrence) &&
    booking.occurrence >= 1 &&
    isDigest(booking.textDigest) &&
    (booking.referenceDigest === null || isDigest(booking.referenceDigest))
  );
}

export function isPendingEntry(entry: PendingEntry, currency: string): boolean {
  return (
    isRecord(entry) &&
    typeof entry.amountMinor === 'bigint' &&
    isCurrency(entry.currency) &&
    entry.currency === currency &&
    isOptionalDate(entry.bookingDate) &&
    isOptionalDate(entry.valueDate) &&
    (entry.bookingDate !== undefined || entry.valueDate !== undefined) &&
    isOptionalText(entry.bankReference) &&
    isOptionalText(entry.description)
  );
}

function isBalance(balance: BookedBalance, currency: string): boolean {
  return (
    isRecord(balance) &&
    balance.kind === 'booked' &&
    typeof balance.amountMinor === 'bigint' &&
    balance.currency === currency &&
    isObservationTime(balance.observedAt)
  );
}

function isClosingBalance(closing: ClosingBalance, currency: string): boolean {
  return isRecord(closing) && isDate(closing.day) && typeof closing.amountMinor === 'bigint' && closing.currency === currency;
}

export function isDelivery(delivery: Delivery, currency: string): delivery is CheckedDelivery {
  if (!isRecord(delivery) || !isUnknownArray(delivery.bookings)) return false;
  const { bookings, balance, added, pending, closingBalance } = delivery;
  return (
    Number.isSafeInteger(added) &&
    added >= 0 &&
    added <= bookings.length &&
    bookings.every((booking) => isStoredBooking(booking, currency)) &&
    (balance === undefined || isBalance(balance, currency)) &&
    (pending === undefined || (isUnknownArray(pending) && pending.every((entry) => isPendingEntry(entry, currency)))) &&
    (closingBalance === undefined || isClosingBalance(closingBalance, currency))
  );
}

export function closesOnRunEnd(delivery: CheckedDelivery, run: DateRange): boolean {
  return delivery.closingBalance === undefined || delivery.closingBalance.day === run.to;
}

function byDateAndKey(a: BookingEvidence, b: BookingEvidence): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

export function evidenceRows(stored: readonly StoredEvidence[], through: string): BookingEvidence[] | undefined {
  const groups = new Map<string, { date: string; key: string; occurrences: BookingOccurrence[] }>();
  for (const { date, key, occurrence, text, reference } of stored) {
    if (!isDate(date) || date > through || !isDigest(key) || !isDigest(text) || (reference !== null && !isDigest(reference))) return;
    const group = groups.get(key) ?? { date, key, occurrences: [] };
    if (group.date !== date || occurrence !== group.occurrences.length + 1) return;
    group.occurrences.push({ text, reference });
    groups.set(key, group);
  }
  return [...groups.values()].sort(byDateAndKey);
}

function canonicalCommitted(committed: CommittedState | null): unknown {
  if (committed === null) return null;
  const { window, through, rows, balance } = committed;
  return {
    window: { from: window.from, to: window.to },
    through,
    rows: [...rows].sort(byDateAndKey).map(({ date, key, occurrences }) => ({
      date,
      key,
      occurrences: occurrences.map(({ text, reference }) => ({ text, reference })),
    })),
    balance: { amountMinor: balance.amountMinor, currency: balance.currency, observedAt: balance.observedAt },
  };
}

export function sameCommitted(a: CommittedState | null, b: CommittedState | null): boolean {
  return stateDigest(canonicalCommitted(a)) === stateDigest(canonicalCommitted(b));
}

export function sameState(a: AccountState, b: AccountState): boolean {
  return a.authHalted === b.authHalted && a.session === b.session && sameCommitted(a.committed, b.committed);
}

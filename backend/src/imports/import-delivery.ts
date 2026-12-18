import type { AccountState, BookingEvidence, CommittedState, Delivery, StoredBooking } from '../banking/account-store';
import { evidenceRows } from '../banking/account-store-checks';
import { bookingEvidence, bookingId, bookingMatchKey } from '../banking/booking-identity';
import type { Booking } from '../banking/fints/types';
import { nextRunAt } from '../sync-jobs/sync-time';
import type { ImportRow } from './import-file';
import type { ImportPlan } from './import-plan';

type StoringPlan = Extract<ImportPlan, { kind: 'firstRead' | 'olderHistory' }>;

/** The commit of an import: the next account state and the delivery the store writes. */
export interface ImportCommit {
  readonly next: AccountState;
  readonly delivery: Delivery;
}

function booking({ bookingDate, valueDate, amountMinor, currency, description, counterparty }: ImportRow): Booking {
  return {
    bookingDate,
    valueDate,
    amountMinor,
    currency,
    entryStatus: 'booked',
    ...(description === undefined ? {} : { description }),
    ...(counterparty === undefined ? {} : { counterparty }),
  };
}

/** Same-key rows count up from 1 in file order, oldest first. */
function storedBookings(accountKey: string, rows: readonly ImportRow[]): StoredBooking[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const entry = booking(row);
    const matchKey = bookingMatchKey(entry);
    const occurrence = (seen.get(matchKey) ?? 0) + 1;
    seen.set(matchKey, occurrence);
    const { text, reference } = bookingEvidence(entry);
    const id = bookingId(accountKey, matchKey, occurrence);
    return Object.freeze({ ...entry, id, matchKey, occurrence, textDigest: text, referenceDigest: reference });
  });
}

function evidenceOf(bookings: readonly StoredBooking[], through: string): BookingEvidence[] | undefined {
  const stored = bookings.map(({ bookingDate, matchKey, occurrence, textDigest, referenceDigest }) => ({
    date: bookingDate,
    key: matchKey,
    occurrence,
    text: textDigest,
    reference: referenceDigest,
  }));
  return evidenceRows(stored, through);
}

/** 00:00 Europe/Berlin of the day after `day`, when the bank's booked balance of `day` is final. */
function startOfNextDay(day: string): string {
  return nextRunAt(new Date(`${day}T12:00:00.000Z`), { hour: 0, minute: 0 }).toISOString();
}

function committedOf(plan: StoringPlan, current: CommittedState | null, rows: readonly BookingEvidence[], currency: string) {
  if (plan.kind === 'olderHistory') return current === null ? undefined : { ...current, rows: [...current.rows, ...rows] };
  const balance = { amountMinor: plan.closingMinor.toString(), currency, observedAt: startOfNextDay(plan.window.to) };
  return { window: plan.window, through: plan.window.to, rows, balance };
}

/** Builds the commit of a storing plan on the account's current state; undefined if the rows do not form valid evidence. */
export function importCommit(accountKey: string, currency: string, plan: StoringPlan, state: AccountState): ImportCommit | undefined {
  const bookings = storedBookings(accountKey, plan.rows);
  const rows = evidenceOf(bookings, plan.window.to);
  const committed = rows === undefined ? undefined : committedOf(plan, state.committed, rows, currency);
  if (committed === undefined) return undefined;
  const { closingMinor: amountMinor, window } = plan;
  const balance = { kind: 'booked', amountMinor, currency, observedAt: committed.balance.observedAt } as const;
  const delivery: Delivery = {
    bookings,
    added: bookings.length,
    closingBalance: { day: window.to, amountMinor, currency },
    ...(plan.kind === 'firstRead' ? { balance } : {}),
  };
  return { next: { ...state, committed }, delivery };
}

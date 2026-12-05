import { SQL } from 'bun';
import type { AccountState, Delivery, StoredBooking } from '../../src/banking/account-store';
import type { LoginIdentity } from '../../src/banking/account-store-checks';
import type { BookedBalance } from '../../src/banking/fints/types';
import { stateDigest } from '../../src/banking/state-values';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { sqlOptions } from '../../src/storage/sql-options';

export const accountKey = 'store-test-account';
export const loginKey = '50010517';
export const account = { accountKey, bankCode: '50010517', iban: 'DE02500105170000000000', currency: 'EUR' };
export const window = { from: '2026-01-01', to: '2026-01-31' } as const;
export const big = 9_007_199_254_740_993n;

export async function newKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export function booking(
  input: { bookingDate: string; amountMinor: bigint; occurrence: number; description?: string; bankReference?: string },
  currency = 'EUR',
): StoredBooking {
  const { bookingDate, amountMinor, occurrence, description, bankReference } = input;
  const matchKey = stateDigest(['booking', bookingDate, bookingDate, amountMinor.toString(), currency]);
  return {
    id: stateDigest(['booking-id', accountKey, matchKey, occurrence]),
    bookingDate,
    valueDate: bookingDate,
    amountMinor,
    currency,
    entryStatus: 'booked',
    ...(description === undefined ? {} : { description }),
    ...(bankReference === undefined ? {} : { bankReference }),
    matchKey,
    occurrence,
    textDigest: stateDigest(['text', bankReference ?? null, description ?? null]),
    referenceDigest: bankReference ? stateDigest(['reference', bankReference]) : null,
  };
}

export const balance: BookedBalance = { kind: 'booked', amountMinor: big, currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' };

export function evidence(rows: readonly StoredBooking[]) {
  const groups = new Map<string, { date: string; key: string; occurrences: { text: string; reference: string | null }[] }>();
  for (const row of [...rows].sort((a, b) => a.occurrence - b.occurrence)) {
    const group = groups.get(row.matchKey) ?? { date: row.bookingDate, key: row.matchKey, occurrences: [] };
    group.occurrences.push({ text: row.textDigest, reference: row.referenceDigest });
    groups.set(row.matchKey, group);
  }
  return [...groups.values()].sort((a, b) => (a.date === b.date ? (a.key < b.key ? -1 : 1) : a.date < b.date ? -1 : 1));
}

export const balanceEvidence = { amountMinor: balance.amountMinor.toString(), currency: balance.currency, observedAt: balance.observedAt };

export function committedState(rows: readonly StoredBooking[], session = 'fixture-session'): AccountState {
  return {
    authHalted: false,
    session,
    committed: {
      window,
      through: window.to,
      rows: evidence(rows),
      balance: balanceEvidence,
    },
  };
}

export function delivery(rows: readonly StoredBooking[], added = rows.length): Delivery {
  return { bookings: rows, balance, added };
}

export const first = booking({ bookingDate: '2026-01-11', amountMinor: -155n, occurrence: 1, description: 'shop', bankReference: 'ref-1' });
export const second = booking({ bookingDate: '2026-01-11', amountMinor: -155n, occurrence: 2, description: 'shop' });
export const third = booking({ bookingDate: '2026-01-05', amountMinor: big, occurrence: 1, description: 'salary' });

export async function withStore(
  database: DatabaseSettings,
  key: CryptoKey,
  run: (store: PostgresAccountStore, db: Database) => Promise<void>,
) {
  const db = openDatabase(database);
  try {
    await run(new PostgresAccountStore(db, key, account), db);
  } finally {
    await closeDatabase(db);
  }
}

export async function withClient<R>(database: DatabaseSettings, run: (sql: SQL) => Promise<R>): Promise<R> {
  const sql = new SQL(sqlOptions(database));
  try {
    return await run(sql);
  } finally {
    await sql.close();
  }
}

export async function rejectionOf(promise: Promise<void>): Promise<unknown> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof Error ? { reason: (error as { reason?: unknown }).reason, message: error.message } : error;
  }
}

export async function counts(sql: SQL) {
  const [row]: { bookings: number; snapshots: number; states: number; runs: number; open: number }[] = await sql`
    select (select count(*)::int from bookings) as bookings,
      (select count(*)::int from balance_snapshots) as snapshots,
      (select count(*)::int from sync_state) as states,
      (select count(*)::int from sync_runs) as runs,
      (select count(*)::int from sync_runs where finished_at is null) as open`;
  return row;
}

export const secondKey = 'store-test-second';
export const secondAccount = { ...account, accountKey: secondKey, iban: 'DE89370400440532013000' };
export const secondFirst = { ...first, id: stateDigest(['booking-id', secondKey, first.matchKey, 1]) };

export async function withLoginStore(
  database: DatabaseSettings,
  key: CryptoKey,
  run: (store: PostgresAccountStore, db: Database) => Promise<void>,
  accounts: readonly (typeof account)[] = [account, secondAccount],
  login?: LoginIdentity,
) {
  const db = openDatabase(database);
  try {
    await run(new PostgresAccountStore(db, key, accounts, login), db);
  } finally {
    await closeDatabase(db);
  }
}

export function halt(store: PostgresAccountStore, key: string) {
  return store.withAccount(key, null, async (tx) => {
    await tx.commit({ ...tx.state, authHalted: true });
    return 'halted';
  });
}

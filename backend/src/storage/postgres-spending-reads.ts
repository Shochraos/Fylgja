import { and, asc, eq, gte, inArray, lte, type SQLWrapper, sql } from 'drizzle-orm';
import type { SpendingRow } from '../categories/spending';
import type { Database, Transaction } from './database';
import { syncedPendingAccount } from './pending-entry-account';
import { pendingEntryDay } from './pending-entry-day';
import { accountAccess, accounts, bookingCategories, bookings, categories, pendingBookings } from './schema';

export interface MonthSpendingRow extends SpendingRow {
  month: string;
}

export interface SpendingQuery {
  readonly from: string;
  readonly to: string;
  readonly accounts: readonly string[] | undefined;
  readonly pending: boolean;
  readonly today: string;
}

interface SummedRow {
  readonly month: string;
  readonly currency: string;
  readonly net: string;
  readonly outgoing: string;
  readonly netCount: number;
  readonly outgoingCount: number;
  readonly incomingCount: number;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

function monthOf(day: SQLWrapper) {
  return sql<string>`to_char(${day}, 'YYYY-MM')`;
}

function sums(amount: typeof bookings.amountMinor | typeof pendingBookings.amountMinor) {
  return {
    net: sql<string>`sum(${amount})::text`,
    outgoing: sql<string>`coalesce(sum(${amount}) filter (where ${amount} < 0), 0)::text`,
    netCount: sql<number>`count(*)::int`,
    outgoingCount: sql<number>`(count(*) filter (where ${amount} < 0))::int`,
    incomingCount: sql<number>`(count(*) filter (where ${amount} > 0))::int`,
  };
}

function amounts({ net, outgoing, netCount, outgoingCount, incomingCount }: SummedRow) {
  return { netMinor: BigInt(net), outgoingMinor: BigInt(outgoing), netCount, outgoingCount, incomingCount };
}

export function chosenAccounts(owned: readonly string[], ids: readonly string[] | undefined): readonly string[] | 'notFound' {
  if (ids === undefined) return owned;
  const known = new Set(owned);
  return ids.every((id) => known.has(id)) ? [...new Set(ids)] : 'notFound';
}

export async function ownedAccounts(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner')));
  return rows.map((row) => row.id);
}

async function bookedRows(tx: Transaction, userId: string, ids: readonly string[], query: SpendingQuery): Promise<MonthSpendingRow[]> {
  const month = monthOf(bookings.bookingDate);
  const rows = await tx
    .select({ month, currency: bookings.currency, categoryId: categories.id, builtIn: categories.builtIn, ...sums(bookings.amountMinor) })
    .from(bookings)
    .leftJoin(bookingCategories, and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId)))
    .leftJoin(categories, and(eq(categories.id, bookingCategories.categoryId), eq(categories.userId, userId)))
    .where(and(inArray(bookings.accountId, [...ids]), gte(bookings.bookingDate, query.from), lte(bookings.bookingDate, query.to)))
    .groupBy(month, bookings.currency, categories.id, categories.builtIn)
    .orderBy(asc(month), asc(bookings.currency), asc(categories.id));
  return rows.map((row) => ({
    month: row.month,
    currency: row.currency,
    categoryId: row.categoryId,
    builtIn: row.builtIn,
    pending: false,
    ...amounts(row),
  }));
}

async function pendingRows(tx: Transaction, ids: readonly string[], query: SpendingQuery): Promise<MonthSpendingRow[]> {
  const day = pendingEntryDay(query.today);
  const rows = await tx
    .select({ month: monthOf(day), currency: pendingBookings.currency, ...sums(pendingBookings.amountMinor) })
    .from(pendingBookings)
    .innerJoin(accounts, syncedPendingAccount())
    .where(and(inArray(pendingBookings.accountId, [...ids]), gte(day, query.from), lte(day, query.to)))
    .groupBy(pendingBookings.currency)
    .orderBy(asc(pendingBookings.currency));
  return rows.map((row) => ({
    month: row.month,
    currency: row.currency,
    categoryId: null,
    builtIn: null,
    pending: true,
    ...amounts(row),
  }));
}

export class PostgresSpendingReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  monthlyRows(userId: string, query: SpendingQuery): Promise<readonly MonthSpendingRow[] | 'notFound'> {
    return this.#db.transaction((tx) => this.#monthlyRows(tx, userId, query), snapshotRead);
  }

  async #monthlyRows(tx: Transaction, userId: string, query: SpendingQuery): Promise<readonly MonthSpendingRow[] | 'notFound'> {
    const ids = chosenAccounts(await ownedAccounts(tx, userId), query.accounts);
    if (ids === 'notFound') return 'notFound';
    if (ids.length === 0) return [];
    const booked = await bookedRows(tx, userId, ids, query);
    if (!query.pending) return booked;
    return [...booked, ...(await pendingRows(tx, ids, query))];
  }
}

import { and, asc, desc, eq, gte, isNull, lte, type SQLWrapper, sql } from 'drizzle-orm';
import { daysOfMonth } from '../dates/calendar-month';
import type { Database, Transaction } from './database';
import { accountDisplayName } from './item-display-name';
import { accountAccess, accounts, bookingCategories, bookings, pendingBookings } from './schema';

export interface BookedRow {
  readonly accountId: string;
  readonly accountName: string;
  readonly id: string;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly description: string | null;
  readonly categoryId: string | null;
}

export interface PendingRow {
  readonly accountId: string;
  readonly accountName: string;
  readonly position: number;
  readonly bookingDate: string | null;
  readonly valueDate: string | null;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly description: string | null;
}

export interface RecentRows {
  readonly booked: readonly BookedRow[];
  readonly pending: readonly PendingRow[];
  readonly uncategorized: number;
}

export interface RecentQuery {
  readonly limit: number;
  readonly month: string;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

function ownedBy(accountId: SQLWrapper, userId: string) {
  return and(eq(accountAccess.accountId, accountId), eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner'));
}

function categoryOf(userId: string) {
  return and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId));
}

function newestBooked(tx: Transaction, userId: string, limit: number): Promise<BookedRow[]> {
  return tx
    .select({
      accountId: bookings.accountId,
      accountName: accountDisplayName(),
      id: bookings.id,
      bookingDate: bookings.bookingDate,
      valueDate: bookings.valueDate,
      amountMinor: bookings.amountMinor,
      currency: bookings.currency,
      description: bookings.description,
      categoryId: bookingCategories.categoryId,
    })
    .from(bookings)
    .innerJoin(accountAccess, ownedBy(bookings.accountId, userId))
    .innerJoin(accounts, eq(accounts.id, bookings.accountId))
    .leftJoin(bookingCategories, categoryOf(userId))
    .orderBy(desc(bookings.bookingDate), desc(bookings.id))
    .limit(limit);
}

function newestPending(tx: Transaction, userId: string, limit: number): Promise<PendingRow[]> {
  return tx
    .select({
      accountId: pendingBookings.accountId,
      accountName: accountDisplayName(),
      position: pendingBookings.position,
      bookingDate: pendingBookings.bookingDate,
      valueDate: pendingBookings.valueDate,
      amountMinor: pendingBookings.amountMinor,
      currency: pendingBookings.currency,
      description: pendingBookings.description,
    })
    .from(pendingBookings)
    .innerJoin(accountAccess, ownedBy(pendingBookings.accountId, userId))
    .innerJoin(accounts, eq(accounts.id, pendingBookings.accountId))
    .orderBy(
      desc(sql`coalesce(${pendingBookings.bookingDate}, ${pendingBookings.valueDate})`),
      asc(pendingBookings.accountId),
      asc(pendingBookings.position),
    )
    .limit(limit);
}

async function uncategorizedIn(tx: Transaction, userId: string, month: string): Promise<number> {
  const first = `${month}-01`;
  const last = daysOfMonth(month).at(-1) ?? first;
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(bookings)
    .innerJoin(accountAccess, ownedBy(bookings.accountId, userId))
    .leftJoin(bookingCategories, categoryOf(userId))
    .where(and(gte(bookings.bookingDate, first), lte(bookings.bookingDate, last), isNull(bookingCategories.bookingId)));
  return row?.count ?? 0;
}

export class PostgresTransactionReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  recent(userId: string, query: RecentQuery): Promise<RecentRows> {
    return this.#db.transaction(
      async (tx) => ({
        booked: await newestBooked(tx, userId, query.limit),
        pending: await newestPending(tx, userId, query.limit),
        uncategorized: await uncategorizedIn(tx, userId, query.month),
      }),
      snapshotRead,
    );
  }
}

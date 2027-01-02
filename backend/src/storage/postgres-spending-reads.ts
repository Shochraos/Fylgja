import { and, asc, eq, gte, inArray, lte, type SQLWrapper, sql } from 'drizzle-orm';
import type { AccountTransfers, SpendingRow } from '../categories/spending';
import type { Database, Transaction } from './database';
import { accountAccess, bookingCategories, bookings, categories } from './schema';

export interface MonthSpendingRow extends SpendingRow {
  month: string;
}

export interface PeriodRows {
  readonly spending: readonly MonthSpendingRow[];
  readonly transfers: readonly AccountTransfers[];
}

export interface SpendingQuery {
  readonly from: string;
  readonly to: string;
  readonly accounts: readonly string[] | undefined;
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

const sums = {
  net: sql<string>`sum(${bookings.amountMinor})::text`,
  outgoing: sql<string>`coalesce(sum(${bookings.amountMinor}) filter (where ${bookings.amountMinor} < 0), 0)::text`,
  netCount: sql<number>`count(*)::int`,
  outgoingCount: sql<number>`(count(*) filter (where ${bookings.amountMinor} < 0))::int`,
  incomingCount: sql<number>`(count(*) filter (where ${bookings.amountMinor} > 0))::int`,
};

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
  if (ids.length === 0) return [];
  const month = monthOf(bookings.bookingDate);
  const rows = await tx
    .select({ month, currency: bookings.currency, categoryId: categories.id, builtIn: categories.builtIn, ...sums })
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
    ...amounts(row),
  }));
}

async function transferRows(
  tx: Transaction,
  userId: string,
  ids: readonly string[],
  { from, to }: Pick<SpendingQuery, 'from' | 'to'>,
): Promise<AccountTransfers[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({ accountId: bookings.accountId, currency: bookings.currency, net: sums.net })
    .from(bookings)
    .innerJoin(bookingCategories, and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId)))
    .innerJoin(categories, and(eq(categories.id, bookingCategories.categoryId), eq(categories.userId, userId)))
    .where(
      and(
        eq(categories.builtIn, 'transfer'),
        inArray(bookings.accountId, [...ids]),
        gte(bookings.bookingDate, from),
        lte(bookings.bookingDate, to),
      ),
    )
    .groupBy(bookings.accountId, bookings.currency)
    .having(sql`sum(${bookings.amountMinor}) <> 0`)
    .orderBy(asc(bookings.currency), asc(bookings.accountId));
  return rows.map(({ accountId, currency, net }) => ({ accountId, currency, netMinor: BigInt(net) }));
}

export class PostgresSpendingReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** The rows of the chosen accounts, and the transfers of every owned account, whatever `query.accounts` chooses. */
  periodRows(userId: string, query: SpendingQuery): Promise<PeriodRows | 'notFound'> {
    return this.#db.transaction(async (tx) => {
      const owned = await ownedAccounts(tx, userId);
      const ids = chosenAccounts(owned, query.accounts);
      if (ids === 'notFound') return 'notFound';
      return { spending: await bookedRows(tx, userId, ids, query), transfers: await transferRows(tx, userId, owned, query) };
    }, snapshotRead);
  }

  monthlyRows(userId: string, query: SpendingQuery): Promise<readonly MonthSpendingRow[] | 'notFound'> {
    return this.#db.transaction((tx) => this.#monthlyRows(tx, userId, query), snapshotRead);
  }

  async #monthlyRows(tx: Transaction, userId: string, query: SpendingQuery): Promise<readonly MonthSpendingRow[] | 'notFound'> {
    const ids = chosenAccounts(await ownedAccounts(tx, userId), query.accounts);
    if (ids === 'notFound') return 'notFound';
    return bookedRows(tx, userId, ids, query);
  }
}

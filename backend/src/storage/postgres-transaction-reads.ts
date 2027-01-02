import { and, eq, gte, inArray, isNull, lte, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { AssignmentSource } from '../categories/sorting-kinds';
import { daysOfMonth, monthOf } from '../dates/calendar-month';
import type { TagSource } from '../goals/goal-kinds';
import type { Database, Transaction } from './database';
import { accountDisplayName } from './item-display-name';
import { syncedPendingAccount } from './pending-entry-account';
import { pendingEntryDay } from './pending-entry-day';
import { chosenAccounts, ownedAccounts } from './postgres-spending-reads';
import { accountAccess, accounts, bookingCategories, bookings, categorySuggestions, goalBookings, pendingBookings } from './schema';

export interface BookedRow {
  readonly accountId: string;
  readonly accountName: string;
  readonly id: string;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly description: string | null;
  readonly counterparty: string | null;
  readonly bankReference: string | null;
  readonly categoryId: string | null;
  readonly categorySource: AssignmentSource | null;
  readonly suggestedCategoryId: string | null;
  readonly goal: { readonly id: string; readonly source: TagSource } | null;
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
  readonly bankReference: string | null;
}

export type TransactionEntry = ({ readonly kind: 'booked' } & BookedRow) | ({ readonly kind: 'pending' } & PendingRow);

export type TransactionFilter = 'all' | 'uncategorized' | 'automatic' | 'pending';

export type TransactionSort = 'newest' | 'oldest';

export interface PageQuery {
  readonly limit: number;
  readonly page: number;
  readonly today: string;
  readonly period: { readonly from: string; readonly to: string } | undefined;
  readonly accounts: readonly string[] | undefined;
  readonly search: string | undefined;
  readonly filter: TransactionFilter;
  readonly sort: TransactionSort;
}

export interface TransactionCounts {
  readonly all: number;
  readonly uncategorized: number;
  readonly automatic: number;
  readonly pending: number;
}

export interface TransactionPage {
  readonly entries: readonly TransactionEntry[];
  readonly uncategorized: number;
  readonly counts: TransactionCounts;
}

/** `kind` is 0 for a booked and 1 for a pending entry, so pending entries sort first on the same day when newest first. */
interface EntryRow {
  readonly kind: 0 | 1;
  readonly accountId: string;
  readonly accountName: string;
  readonly id: string | null;
  readonly position: number | null;
  readonly bookingDate: string | null;
  readonly valueDate: string | null;
  readonly amountMinor: string;
  readonly currency: string;
  readonly description: string | null;
  readonly counterparty: string | null;
  readonly bankReference: string | null;
  readonly categoryId: string | null;
  readonly categorySource: AssignmentSource | null;
  readonly suggestedCategoryId: string | null;
  readonly goalId: string | null;
  readonly goalSource: TagSource | null;
}

interface CountRow {
  readonly total: number;
  readonly uncategorized: number;
  readonly automatic: number;
  readonly pending: number;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

function ownedBy(accountId: SQLWrapper, userId: string) {
  return and(eq(accountAccess.accountId, accountId), eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner'));
}

function categoryOf(userId: string) {
  return and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId));
}

function suggestionOf(userId: string) {
  return and(eq(categorySuggestions.bookingId, bookings.id), eq(categorySuggestions.userId, userId));
}

function tagOf(userId: string) {
  return and(eq(goalBookings.bookingId, bookings.id), eq(goalBookings.userId, userId));
}

function entriesOf(userId: string, ids: readonly string[], today: string): SQL {
  return sql`
    select 0 as kind, ${bookings.accountId} as account_id, ${accountDisplayName()} as account_name, ${bookings.id} as id,
      null::integer as position, ${bookings.bookingDate} as booking_date, ${bookings.valueDate} as value_date,
      ${bookings.amountMinor} as amount_minor, ${bookings.currency} as currency, ${bookings.description} as description,
      ${bookings.counterparty} as counterparty, ${bookings.bankReference} as bank_reference,
      ${bookingCategories.categoryId} as category_id, ${bookingCategories.source} as category_source,
      case when ${bookingCategories.categoryId} is null then ${categorySuggestions.categoryId} end as suggested_category_id,
      ${goalBookings.goalId} as goal_id, ${goalBookings.source} as goal_source,
      ${bookings.bookingDate} as day
    from ${bookings}
    inner join ${accounts} on ${eq(accounts.id, bookings.accountId)}
    left join ${bookingCategories} on ${categoryOf(userId)}
    left join ${categorySuggestions} on ${suggestionOf(userId)}
    left join ${goalBookings} on ${tagOf(userId)}
    where ${inArray(bookings.accountId, [...ids])}
    union all
    select 1, ${pendingBookings.accountId}, ${accountDisplayName()}, null::text, ${pendingBookings.position},
      ${pendingBookings.bookingDate}, ${pendingBookings.valueDate}, ${pendingBookings.amountMinor}, ${pendingBookings.currency},
      ${pendingBookings.description}, null::text, ${pendingBookings.bankReference}, null::uuid, null::text, null::uuid, null::uuid, null::text, ${pendingEntryDay(today)}
    from ${pendingBookings}
    inner join ${accounts} on ${syncedPendingAccount()}
    where ${inArray(pendingBookings.accountId, [...ids])}`;
}

function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, '\\$&')}%`;
}

function matching(query: PageQuery): SQL {
  const period = query.period === undefined ? sql`true` : sql`entries.day between ${query.period.from} and ${query.period.to}`;
  const search = query.search === undefined ? sql`true` : sql`entries.description ilike ${likePattern(query.search)} escape '\\'`;
  return sql`${period} and ${search}`;
}

const uncategorizedEntry = sql`entries.kind = 0 and entries.category_id is null`;

const automaticEntry = sql`entries.category_source <> 'user'`;

const pendingEntry = sql`entries.kind = 1`;

const filters: Record<TransactionFilter, SQL> = {
  all: sql`true`,
  uncategorized: uncategorizedEntry,
  automatic: automaticEntry,
  pending: pendingEntry,
};

const orders: Record<TransactionSort, SQL> = {
  newest: sql`entries.day desc nulls last, entries.kind desc, entries.id collate "C" desc, entries.account_id asc, entries.position asc`,
  oldest: sql`entries.day asc nulls first, entries.kind asc, entries.id collate "C" asc, entries.account_id desc, entries.position desc`,
};

function entryOf(row: EntryRow): TransactionEntry {
  const { accountId, accountName, bookingDate, valueDate, currency, description, bankReference } = row;
  const amountMinor = BigInt(row.amountMinor);
  if (row.kind === 1)
    return {
      kind: 'pending',
      accountId,
      accountName,
      position: row.position ?? 0,
      bookingDate,
      valueDate,
      amountMinor,
      currency,
      description,
      bankReference,
    };
  return {
    kind: 'booked',
    accountId,
    accountName,
    id: row.id ?? '',
    bookingDate: bookingDate ?? '',
    valueDate: valueDate ?? '',
    amountMinor,
    currency,
    description,
    counterparty: row.counterparty,
    bankReference,
    categoryId: row.categoryId,
    categorySource: row.categorySource,
    suggestedCategoryId: row.suggestedCategoryId,
    goal: row.goalId === null || row.goalSource === null ? null : { id: row.goalId, source: row.goalSource },
  };
}

async function pageOf(tx: Transaction, userId: string, ids: readonly string[], query: PageQuery): Promise<TransactionEntry[]> {
  const rows = (await tx.execute(sql`
    select entries.kind, entries.account_id::text as "accountId", entries.account_name as "accountName", entries.id,
      entries.position, entries.booking_date::text as "bookingDate", entries.value_date::text as "valueDate",
      entries.amount_minor::text as "amountMinor", entries.currency::text as currency, entries.description,
      entries.counterparty, entries.bank_reference as "bankReference",
      entries.category_id::text as "categoryId", entries.category_source as "categorySource",
      entries.suggested_category_id::text as "suggestedCategoryId", entries.goal_id::text as "goalId", entries.goal_source as "goalSource"
    from (${entriesOf(userId, ids, query.today)}) as entries
    where ${matching(query)} and ${filters[query.filter]}
    order by ${orders[query.sort]}
    limit ${query.limit} offset ${(query.page - 1) * query.limit}`)) as unknown as readonly EntryRow[];
  return rows.map(entryOf);
}

async function countsOf(tx: Transaction, userId: string, ids: readonly string[], query: PageQuery): Promise<TransactionCounts> {
  const [row] = (await tx.execute(sql`
    select count(*)::int as total, (count(*) filter (where ${uncategorizedEntry}))::int as uncategorized,
      (count(*) filter (where ${automaticEntry}))::int as automatic, (count(*) filter (where ${pendingEntry}))::int as pending
    from (${entriesOf(userId, ids, query.today)}) as entries
    where ${matching(query)}`)) as unknown as readonly CountRow[];
  return {
    all: row?.total ?? 0,
    uncategorized: row?.uncategorized ?? 0,
    automatic: row?.automatic ?? 0,
    pending: row?.pending ?? 0,
  };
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

  page(userId: string, query: PageQuery): Promise<TransactionPage | 'notFound'> {
    return this.#db.transaction((tx) => this.#page(tx, userId, query), snapshotRead);
  }

  async #page(tx: Transaction, userId: string, query: PageQuery): Promise<TransactionPage | 'notFound'> {
    const ids = chosenAccounts(await ownedAccounts(tx, userId), query.accounts);
    if (ids === 'notFound') return 'notFound';
    const uncategorized = await uncategorizedIn(tx, userId, monthOf(query.today));
    if (ids.length === 0) return { entries: [], uncategorized, counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 } };
    return { entries: await pageOf(tx, userId, ids, query), uncategorized, counts: await countsOf(tx, userId, ids, query) };
  }
}

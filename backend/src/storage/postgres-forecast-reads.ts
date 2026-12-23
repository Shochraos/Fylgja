import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { StoredBalanceForecast } from '../forecast/balance-path';
import type { Assumptions, HistoryBooking, MonthCategorySum, PlannedEvent } from '../forecast/forecast-types';
import { sumsSince } from '../forecast/history-months';
import type { RecurringChoice } from '../forecast/recurring-choices';
import type { Database, Transaction } from './database';
import { balanceForecastOf } from './postgres-balance-forecasts';
import { assumptionsOf, eventsOf } from './postgres-forecast-settings';
import { type ManualFigures, manualFiguresIn } from './postgres-manual-reads';
import { type AccountFigures, accountFiguresIn, type DepotFigures, depotFiguresIn } from './postgres-net-worth-reads';
import { recurringChoicesOf } from './postgres-recurring-choices';
import { bookingCategories, bookings, categories } from './schema';

/** Everything one forecast response reads, from one database snapshot. */
export interface ForecastSnapshot {
  readonly accounts: readonly AccountFigures[];
  readonly depots: readonly DepotFigures[];
  readonly manual: readonly ManualFigures[];
  readonly sums: readonly MonthCategorySum[];
  readonly bookings: readonly HistoryBooking[];
  readonly events: readonly PlannedEvent[];
  readonly assumptions: Assumptions;
  readonly balanceForecast: StoredBalanceForecast | null;
  /** The user's choices on monthly payments, by payment ID. */
  readonly choices: ReadonlyMap<string, RecurringChoice>;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

const month = sql<string>`to_char(${bookings.bookingDate}, 'YYYY-MM')`;

const transfer = sql<boolean>`coalesce(${categories.builtIn} = 'transfer', false)`;

/** The accounts whose bookings the forecast rules can use: owned and still synced. */
function bookingAccounts(accounts: readonly AccountFigures[]): AccountFigures[] {
  return accounts.filter((account) => account.role === 'owner' && account.synced);
}

function userCategories(userId: string) {
  return {
    assignment: and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId)),
    category: and(eq(categories.id, bookingCategories.categoryId), eq(categories.userId, userId)),
  };
}

/** The booked sums of the accounts from `since`, inside the caller's transaction, with the user's own Transfer category marked. */
export async function monthCategorySums(
  tx: Transaction,
  userId: string,
  ids: readonly string[],
  since: string,
): Promise<MonthCategorySum[]> {
  const joins = userCategories(userId);
  const rows = await tx
    .select({
      accountId: bookings.accountId,
      month,
      currency: bookings.currency,
      categoryId: categories.id,
      transfer,
      inMinor: sql<string>`coalesce(sum(${bookings.amountMinor}) filter (where ${bookings.amountMinor} > 0), 0)::text`,
      outMinor: sql<string>`coalesce(sum(${bookings.amountMinor}) filter (where ${bookings.amountMinor} < 0), 0)::text`,
    })
    .from(bookings)
    .leftJoin(bookingCategories, joins.assignment)
    .leftJoin(categories, joins.category)
    .where(and(inArray(bookings.accountId, [...ids]), gte(bookings.bookingDate, since)))
    .groupBy(bookings.accountId, month, bookings.currency, categories.id, categories.builtIn)
    .orderBy(asc(bookings.accountId), asc(month), asc(bookings.currency), asc(categories.id));
  return rows.map((row) => ({ ...row, inMinor: BigInt(row.inMinor), outMinor: BigInt(row.outMinor) }));
}

/** The booked bookings of the accounts from `since`, inside the caller's transaction, with the user's own Transfer category marked. */
export function historyBookings(tx: Transaction, userId: string, ids: readonly string[], since: string): Promise<HistoryBooking[]> {
  const joins = userCategories(userId);
  return tx
    .select({
      id: bookings.id,
      accountId: bookings.accountId,
      bookingDate: bookings.bookingDate,
      amountMinor: bookings.amountMinor,
      currency: bookings.currency,
      counterparty: bookings.counterparty,
      description: bookings.description,
      transfer,
    })
    .from(bookings)
    .leftJoin(bookingCategories, joins.assignment)
    .leftJoin(categories, joins.category)
    .where(and(inArray(bookings.accountId, [...ids]), gte(bookings.bookingDate, since)))
    .orderBy(asc(bookings.accountId), asc(bookings.bookingDate), asc(bookings.id));
}

async function snapshotIn(tx: Transaction, userId: string, since: string): Promise<ForecastSnapshot> {
  const accounts = await accountFiguresIn(tx, userId, since);
  const depots = await depotFiguresIn(tx, userId, since);
  const manual = await manualFiguresIn(tx, userId, since);
  const owned = bookingAccounts(accounts);
  const ids = owned.map((account) => account.id);
  const sumsFrom = sumsSince(
    owned.map((account) => account.through),
    since,
  );
  return {
    accounts,
    depots,
    manual: manual.accounts,
    sums: ids.length === 0 ? [] : await monthCategorySums(tx, userId, ids, sumsFrom),
    bookings: ids.length === 0 ? [] : await historyBookings(tx, userId, ids, since),
    events: await eventsOf(tx, userId),
    assumptions: await assumptionsOf(tx, userId),
    balanceForecast: await balanceForecastOf(tx, userId),
    choices: await recurringChoicesOf(tx, userId),
  };
}

export class PostgresForecastReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /**
   * The figures, booked bookings from `since`, monthly sums from `since` or 12 months before the earliest `through` of the
   * owned, synced accounts when that is earlier, planned events, assumptions, the model's stored forecast and the choices
   * on monthly payments of one user in one read-only repeatable-read transaction.
   */
  snapshot(userId: string, since: string): Promise<ForecastSnapshot> {
    const user = userId.toLowerCase();
    return this.#db.transaction((tx) => snapshotIn(tx, user, since), snapshotRead);
  }
}

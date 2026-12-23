import { eq } from 'drizzle-orm';
import type { HistoryBooking, MonthCategorySum, PlannedEvent } from '../../src/forecast/forecast-types';
import { isHistoryAccount } from '../../src/read-api/cash-accounts';
import type { Database } from '../../src/storage/database';
import { trendAccountsOf } from '../../src/storage/postgres-balance-forecasts';
import { historyBookings, monthCategorySums } from '../../src/storage/postgres-forecast-reads';
import { type AccountFigures, accountFiguresIn } from '../../src/storage/postgres-net-worth-reads';
import { plannedEvents, users } from '../../src/storage/schema';

export interface EnteredEvent extends PlannedEvent {
  readonly createdAt: Date;
}

export interface ForecastHistory {
  readonly accounts: readonly AccountFigures[];
  readonly trendAccounts: readonly string[] | null;
  readonly sums: readonly MonthCategorySum[];
  readonly bookings: readonly HistoryBooking[];
  readonly events: readonly EnteredEvent[];
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

/** Earlier than any booking a bank still reports. */
const everything = '1970-01-01';

/** All that a forecast of any past day could read, or nothing without the user. It reads only what release 1.1 stores too. */
export function forecastHistory(db: Database, username: string): Promise<ForecastHistory | undefined> {
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.username, username.toLowerCase()));
    if (user === undefined) return undefined;
    const accounts = await accountFiguresIn(tx, user.id, everything);
    const ids = accounts.filter(isHistoryAccount).map(({ id }) => id);
    return {
      accounts,
      trendAccounts: await trendAccountsOf(tx, user.id, accounts),
      sums: ids.length === 0 ? [] : await monthCategorySums(tx, user.id, ids, everything),
      bookings: ids.length === 0 ? [] : await historyBookings(tx, user.id, ids, everything),
      events: await tx.select().from(plannedEvents).where(eq(plannedEvents.userId, user.id)),
    };
  }, snapshotRead);
}

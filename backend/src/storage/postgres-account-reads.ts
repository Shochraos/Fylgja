import { and, asc, desc, eq, gte, inArray, lt, lte, or, type SQL, sql } from 'drizzle-orm';
import type { AccessRole } from '../access/item-access';
import type { AccountKind } from '../banking/account-kind';
import type { ReadKind } from '../banking/read-kind';
import type { BookingCursor } from '../read-api/booking-cursor';
import type { Database } from './database';
import { accountDisplayName } from './item-display-name';
import { heldLoginOf } from './postgres-held-login';
import { sharer, sharerColumns, sharerOf, withSharedBy } from './postgres-shared-by';
import type { SharePerson } from './postgres-user-lookup';
import {
  accountAccess,
  accounts,
  balanceSnapshots,
  bankLogins,
  bookingCategories,
  bookings,
  pendingBookings,
  syncRuns,
  syncState,
} from './schema';

export interface DateRange {
  readonly from: string | undefined;
  readonly to: string | undefined;
}

export interface BalanceRecord {
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly observedAt: Date;
}

export interface RunSummary {
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly result: string | null;
  readonly reason: string | null;
}

export interface RunRecord extends RunSummary {
  readonly kind: ReadKind;
  readonly windowFrom: string;
  readonly windowTo: string;
  readonly added: number | null;
}

export interface AccountSummary {
  readonly id: string;
  readonly role: AccessRole;
  readonly bankCode: string;
  readonly iban: string;
  readonly currency: string;
  readonly displayName: string;
  readonly accountKind: AccountKind | null;
  readonly loginId: string | null;
  readonly synced: boolean;
  readonly sharedBy: SharePerson | null;
  readonly balance: BalanceRecord | null;
  readonly through: string | null;
  readonly lastRun: RunSummary | null;
}

export interface BookingRecord {
  readonly id: string;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly description: string | null;
  readonly bankReference: string | null;
  readonly categoryId: string | null;
}

export interface BookingQuery extends DateRange {
  readonly after: BookingCursor | undefined;
  readonly limit: number;
}

export interface BookingPage {
  readonly bookings: readonly BookingRecord[];
  readonly next: BookingCursor | undefined;
}

export interface PendingRecord {
  readonly position: number;
  readonly bookingDate: string | null;
  readonly valueDate: string | null;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly description: string | null;
  readonly bankReference: string | null;
}

const dayMs = 86_400_000;

const balanceColumns = {
  amountMinor: balanceSnapshots.amountMinor,
  currency: balanceSnapshots.currency,
  observedAt: balanceSnapshots.observedAt,
};

const runSummaryColumns = {
  startedAt: syncRuns.startedAt,
  finishedAt: syncRuns.finishedAt,
  result: syncRuns.result,
  reason: syncRuns.reason,
};

const bookingColumns = {
  id: bookings.id,
  bookingDate: bookings.bookingDate,
  valueDate: bookings.valueDate,
  amountMinor: bookings.amountMinor,
  currency: bookings.currency,
  description: bookings.description,
  bankReference: bookings.bankReference,
};

function startOfDay(day: string, offsetDays = 0): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + offsetDays * dayMs);
}

function bookingFilter(accountId: string, { from, to, after }: BookingQuery): SQL | undefined {
  const conditions: (SQL | undefined)[] = [eq(bookings.accountId, accountId)];
  if (from !== undefined) conditions.push(gte(bookings.bookingDate, from));
  if (to !== undefined) conditions.push(lte(bookings.bookingDate, to));
  if (after !== undefined) {
    const sameDayBefore = and(eq(bookings.bookingDate, after.bookingDate), lt(bookings.id, after.id));
    conditions.push(or(lt(bookings.bookingDate, after.bookingDate), sameDayBefore));
  }
  return and(...conditions);
}

function balanceFilter(accountId: string, { from, to }: DateRange): SQL | undefined {
  const conditions: SQL[] = [eq(balanceSnapshots.accountId, accountId)];
  if (from !== undefined) conditions.push(gte(balanceSnapshots.observedAt, startOfDay(from)));
  if (to !== undefined) conditions.push(lt(balanceSnapshots.observedAt, startOfDay(to, 1)));
  return and(...conditions);
}

export class PostgresAccountReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async list(userId: string): Promise<readonly AccountSummary[]> {
    const rows = await this.#db
      .select({
        id: accounts.id,
        role: accountAccess.role,
        bankCode: accounts.bankCode,
        iban: accounts.iban,
        currency: accounts.currency,
        displayName: accountDisplayName(),
        accountKind: accounts.kind,
        loginId: bankLogins.id,
        synced: sql<boolean>`${accounts.loginId} is not null`,
        through: syncState.through,
        ...sharerColumns,
      })
      .from(accountAccess)
      .innerJoin(accounts, eq(accounts.id, accountAccess.accountId))
      .leftJoin(bankLogins, heldLoginOf(accounts.loginId, userId))
      .leftJoin(syncState, eq(syncState.accountId, accounts.id))
      .leftJoin(sharer, sharerOf(accountAccess.grantedBy))
      .where(eq(accountAccess.userId, userId))
      .orderBy(asc(accounts.createdAt), asc(accounts.id));
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const balances = await this.#latestBalances(ids);
    const runs = await this.#latestRuns(ids);
    return rows.map(withSharedBy).map((row) => ({
      ...row,
      through: row.through ?? null,
      balance: balances.get(row.id) ?? null,
      lastRun: runs.get(row.id) ?? null,
    }));
  }

  async bookings(userId: string, accountId: string, query: BookingQuery): Promise<BookingPage> {
    const rows = await this.#db
      .select({ ...bookingColumns, categoryId: bookingCategories.categoryId })
      .from(bookings)
      .leftJoin(
        accountAccess,
        and(eq(accountAccess.accountId, bookings.accountId), eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner')),
      )
      .leftJoin(bookingCategories, and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, accountAccess.userId)))
      .where(bookingFilter(accountId, query))
      .orderBy(desc(bookings.bookingDate), desc(bookings.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const next = rows.length > query.limit && last !== undefined ? { bookingDate: last.bookingDate, id: last.id } : undefined;
    return { bookings: page, next };
  }

  pending(accountId: string): Promise<readonly PendingRecord[]> {
    return this.#db
      .select({
        position: pendingBookings.position,
        bookingDate: pendingBookings.bookingDate,
        valueDate: pendingBookings.valueDate,
        amountMinor: pendingBookings.amountMinor,
        currency: pendingBookings.currency,
        description: pendingBookings.description,
        bankReference: pendingBookings.bankReference,
      })
      .from(pendingBookings)
      .where(eq(pendingBookings.accountId, accountId))
      .orderBy(asc(pendingBookings.position));
  }

  balances(accountId: string, range: DateRange): Promise<readonly BalanceRecord[]> {
    return this.#db
      .select(balanceColumns)
      .from(balanceSnapshots)
      .where(balanceFilter(accountId, range))
      .orderBy(asc(balanceSnapshots.observedAt), asc(balanceSnapshots.id));
  }

  runs(accountId: string, limit: number): Promise<readonly RunRecord[]> {
    return this.#db
      .select({
        kind: syncRuns.kind,
        ...runSummaryColumns,
        windowFrom: syncRuns.windowFrom,
        windowTo: syncRuns.windowTo,
        added: syncRuns.added,
      })
      .from(syncRuns)
      .where(eq(syncRuns.accountId, accountId))
      .orderBy(desc(syncRuns.startedAt), desc(syncRuns.id))
      .limit(limit);
  }

  async #latestBalances(ids: readonly string[]): Promise<Map<string, BalanceRecord>> {
    const rows = await this.#db
      .selectDistinctOn([balanceSnapshots.accountId], { accountId: balanceSnapshots.accountId, ...balanceColumns })
      .from(balanceSnapshots)
      .where(inArray(balanceSnapshots.accountId, [...ids]))
      .orderBy(balanceSnapshots.accountId, desc(balanceSnapshots.observedAt), desc(balanceSnapshots.id));
    return new Map(rows.map(({ accountId, ...balance }) => [accountId, balance]));
  }

  async #latestRuns(ids: readonly string[]): Promise<Map<string, RunSummary>> {
    const rows = await this.#db
      .selectDistinctOn([syncRuns.accountId], { accountId: syncRuns.accountId, ...runSummaryColumns })
      .from(syncRuns)
      .where(and(inArray(syncRuns.accountId, [...ids]), eq(syncRuns.kind, 'sync')))
      .orderBy(syncRuns.accountId, desc(syncRuns.startedAt), desc(syncRuns.id));
    return new Map(rows.map(({ accountId, ...run }) => [accountId, run]));
  }
}

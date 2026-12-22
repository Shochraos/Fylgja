import { and, asc, desc, eq, gt, gte, inArray, lte, max, sql } from 'drizzle-orm';
import type { AccessRole } from '../access/item-access';
import type { AccountKind } from '../banking/account-kind';
import { addDays } from '../dates/calendar-month';
import { coverageStart } from '../net-worth/account-day-balance';
import { statementWindowStart } from '../net-worth/depot-figures';
import type { AccountHistory, DailySum, DayWindow, DepotStatementFigures, HoldingFigures } from '../net-worth/figures';
import type { Database, Transaction } from './database';
import { accountDisplayName, depotDisplayName } from './item-display-name';
import { syncedPendingAccount } from './pending-entry-account';
import { newestFirst } from './postgres-depot-reads';
import { heldLoginOf } from './postgres-held-login';
import { sharer, sharerColumns, sharerOf, withSharedBy } from './postgres-shared-by';
import type { SharePerson } from './postgres-user-lookup';
import {
  accountAccess,
  accounts,
  balanceSnapshots,
  bankLogins,
  bookings,
  closingBalances,
  depotAccess,
  depotHoldings,
  depotStatements,
  depots,
  pendingBookings,
  syncRuns,
  syncState,
} from './schema';

export interface AccountFigures {
  readonly id: string;
  readonly role: AccessRole;
  readonly loginId: string | null;
  readonly sharedBy: SharePerson | null;
  readonly bankCode: string;
  readonly iban: string;
  readonly currency: string;
  readonly displayName: string;
  readonly accountKind: AccountKind | null;
  readonly through: string | null;
  readonly coveredFrom: string | null;
  readonly synced: boolean;
  readonly current: { readonly amountMinor: bigint; readonly observedAt: Date } | null;
  /** The sum of the account's pending entries, whatever their dates; null when it has none or no login syncs it. */
  readonly pendingMinor: bigint | null;
  readonly lastCompleteSync: Date | null;
  readonly history: AccountHistory | null;
}

export interface DepotFigures {
  readonly id: string;
  readonly role: AccessRole;
  readonly loginId: string | null;
  readonly sharedBy: SharePerson | null;
  readonly bankCode: string;
  readonly depotNumber: string;
  readonly displayName: string;
  readonly statements: readonly DepotStatementFigures[];
  readonly latest: DepotStatementFigures | null;
  readonly lastCompleteSync: Date | null;
}

interface BankRead {
  readonly accountId: string;
  readonly closingId: number;
  readonly day: string;
  readonly amountMinor: bigint;
  readonly window: DayWindow;
  readonly syncFinishedAt: Date | null;
}

interface BankReadSummary {
  anchor: BankRead;
  readonly windows: DayWindow[];
  lastCompleteSync: Date | null;
}

interface StatementRow extends Omit<DepotStatementFigures, 'holdings'> {
  readonly id: number;
  readonly depotId: string;
}

const statementColumns = {
  id: depotStatements.id,
  depotId: depotStatements.depotId,
  statementDate: depotStatements.statementDate,
  observedAt: depotStatements.observedAt,
  totalMinor: depotStatements.totalMinor,
  totalCurrency: depotStatements.totalCurrency,
};

const holdingColumns = {
  statementId: depotHoldings.statementId,
  quantity: depotHoldings.quantity,
  quantityKind: depotHoldings.quantityKind,
  valueMinor: depotHoldings.valueMinor,
  valueCurrency: depotHoldings.valueCurrency,
  acquisitionPrice: depotHoldings.acquisitionPrice,
  acquisitionCurrency: depotHoldings.acquisitionCurrency,
};

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

function isNewer(candidate: BankRead, current: BankRead): boolean {
  return candidate.day > current.day || (candidate.day === current.day && candidate.closingId > current.closingId);
}

function laterSync(current: Date | null, candidate: Date | null): Date | null {
  if (candidate === null) return current;
  return current === null || candidate > current ? candidate : current;
}

function summarize(reads: readonly BankRead[]): Map<string, BankReadSummary> {
  const summaries = new Map<string, BankReadSummary>();
  for (const read of reads) {
    const summary = summaries.get(read.accountId) ?? { anchor: read, windows: [], lastCompleteSync: null };
    summary.windows.push(read.window);
    summary.lastCompleteSync = laterSync(summary.lastCompleteSync, read.syncFinishedAt);
    if (isNewer(read, summary.anchor)) summary.anchor = read;
    summaries.set(read.accountId, summary);
  }
  return summaries;
}

function laterDay(left: string, right: string): string {
  return left > right ? left : right;
}

function historyOf(summary: BankReadSummary | undefined, dailySums: readonly DailySum[] | undefined, since: string): AccountHistory | null {
  if (summary === undefined) return null;
  return {
    closingDay: summary.anchor.day,
    closingMinor: summary.anchor.amountMinor,
    coverageFrom: laterDay(coverageStart(summary.anchor.window, summary.windows), since),
    dailySums: dailySums ?? [],
  };
}

function coveredFromOf(summary: BankReadSummary | undefined, through: string | null): string | null {
  if (summary === undefined || through === null) return null;
  return coverageStart(summary.anchor.window, summary.windows);
}

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group === undefined) groups.set(key(row), [row]);
    else group.push(row);
  }
  return groups;
}

/** Every account the user can read with its figures, inside the caller's transaction. */
export async function accountFiguresIn(tx: Transaction, userId: string, since: string): Promise<readonly AccountFigures[]> {
  const rows = await tx
    .select({
      id: accounts.id,
      role: accountAccess.role,
      loginId: bankLogins.id,
      bankCode: accounts.bankCode,
      iban: accounts.iban,
      currency: accounts.currency,
      displayName: accountDisplayName(),
      accountKind: accounts.kind,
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
  const summaries = summarize(await bankReads(tx, ids));
  const current = await currentBalances(tx, ids);
  const pending = await pendingSums(tx, ids);
  const sums = await dailySums(tx, ids, since);
  return rows.map(withSharedBy).map((row) => ({
    ...row,
    through: row.through ?? null,
    coveredFrom: coveredFromOf(summaries.get(row.id), row.through ?? null),
    current: current.get(row.id) ?? null,
    pendingMinor: pending.get(row.id) ?? null,
    lastCompleteSync: summaries.get(row.id)?.lastCompleteSync ?? null,
    history: historyOf(summaries.get(row.id), sums.get(row.id), since),
  }));
}

/** One account's day-balance history over its whole coverage, inside the caller's transaction; null before its first closing balance. */
export async function accountHistoryIn(tx: Transaction, rawAccountId: string): Promise<AccountHistory | null> {
  const accountId = rawAccountId.toLowerCase();
  const summary = summarize(await bankReads(tx, [accountId])).get(accountId);
  if (summary === undefined) return null;
  const since = addDays(coverageStart(summary.anchor.window, summary.windows), -1);
  return historyOf(summary, (await dailySums(tx, [accountId], since)).get(accountId), since);
}

/** Every depot the user can read with its statements, inside the caller's transaction. */
export async function depotFiguresIn(tx: Transaction, userId: string, since: string): Promise<readonly DepotFigures[]> {
  const rows = await tx
    .select({
      id: depots.id,
      role: depotAccess.role,
      loginId: bankLogins.id,
      bankCode: depots.bankCode,
      depotNumber: depots.depotNumber,
      displayName: depotDisplayName(),
      ...sharerColumns,
    })
    .from(depotAccess)
    .innerJoin(depots, eq(depots.id, depotAccess.depotId))
    .leftJoin(bankLogins, heldLoginOf(depots.loginId, userId))
    .leftJoin(sharer, sharerOf(depotAccess.grantedBy))
    .where(eq(depotAccess.userId, userId))
    .orderBy(asc(depots.createdAt), asc(depots.id));
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const recent = await recentStatements(tx, ids, statementWindowStart(since));
  const newest = await newestStatements(tx, ids);
  const holdings = await holdingsOf(
    tx,
    [...recent, ...newest].map((statement) => statement.id),
  );
  const withHoldings = ({ id, depotId: _, ...statement }: StatementRow): DepotStatementFigures => ({
    ...statement,
    holdings: holdings.get(id) ?? [],
  });
  const statements = groupBy(recent, (statement) => statement.depotId);
  const latest = new Map(newest.map((statement) => [statement.depotId, withHoldings(statement)]));
  return rows.map(withSharedBy).map((row) => ({
    ...row,
    statements: (statements.get(row.id) ?? []).map(withHoldings),
    latest: latest.get(row.id) ?? null,
    lastCompleteSync: latest.get(row.id)?.observedAt ?? null,
  }));
}

async function bankReads(tx: Transaction, ids: readonly string[]): Promise<BankRead[]> {
  const rows = await tx
    .select({
      accountId: closingBalances.accountId,
      closingId: closingBalances.id,
      day: closingBalances.day,
      amountMinor: closingBalances.amountMinor,
      from: syncRuns.windowFrom,
      to: syncRuns.windowTo,
      kind: syncRuns.kind,
      finishedAt: syncRuns.finishedAt,
    })
    .from(closingBalances)
    .innerJoin(syncRuns, eq(syncRuns.id, closingBalances.syncRunId))
    .where(inArray(closingBalances.accountId, [...ids]));
  return rows.map(({ from, to, kind, finishedAt, ...read }) => ({
    ...read,
    window: { from, to },
    syncFinishedAt: kind === 'sync' ? finishedAt : null,
  }));
}

async function currentBalances(tx: Transaction, ids: readonly string[]): Promise<Map<string, { amountMinor: bigint; observedAt: Date }>> {
  const rows = await tx
    .selectDistinctOn([balanceSnapshots.accountId], {
      accountId: balanceSnapshots.accountId,
      amountMinor: balanceSnapshots.amountMinor,
      observedAt: balanceSnapshots.observedAt,
    })
    .from(balanceSnapshots)
    .innerJoin(closingBalances, eq(closingBalances.syncRunId, balanceSnapshots.syncRunId))
    .where(inArray(balanceSnapshots.accountId, [...ids]))
    .orderBy(balanceSnapshots.accountId, desc(balanceSnapshots.id));
  return new Map(rows.map(({ accountId, ...balance }) => [accountId, balance]));
}

async function pendingSums(tx: Transaction, ids: readonly string[]): Promise<Map<string, bigint>> {
  const rows = await tx
    .select({ accountId: pendingBookings.accountId, total: sql<string>`sum(${pendingBookings.amountMinor})::text` })
    .from(pendingBookings)
    .innerJoin(accounts, syncedPendingAccount())
    .where(inArray(pendingBookings.accountId, [...ids]))
    .groupBy(pendingBookings.accountId);
  return new Map(rows.map(({ accountId, total }) => [accountId, BigInt(total)]));
}

async function dailySums(tx: Transaction, ids: readonly string[], since: string): Promise<Map<string, DailySum[]>> {
  const closingDays = tx
    .select({ accountId: closingBalances.accountId, day: max(closingBalances.day).as('closing_day') })
    .from(closingBalances)
    .where(inArray(closingBalances.accountId, [...ids]))
    .groupBy(closingBalances.accountId)
    .as('closing_days');
  const rows = await tx
    .select({ accountId: bookings.accountId, day: bookings.bookingDate, total: sql<string>`sum(${bookings.amountMinor})::text` })
    .from(bookings)
    .innerJoin(closingDays, eq(closingDays.accountId, bookings.accountId))
    .where(and(gt(bookings.bookingDate, since), lte(bookings.bookingDate, closingDays.day)))
    .groupBy(bookings.accountId, bookings.bookingDate)
    .orderBy(bookings.accountId, asc(bookings.bookingDate));
  const sums = rows.map(({ accountId, day, total }) => ({ accountId, day, amountMinor: BigInt(total) }));
  const grouped = groupBy(sums, (sum) => sum.accountId);
  return new Map([...grouped].map(([accountId, days]) => [accountId, days.map(({ day, amountMinor }) => ({ day, amountMinor }))]));
}

function recentStatements(tx: Transaction, ids: readonly string[], from: string): Promise<StatementRow[]> {
  return tx
    .select(statementColumns)
    .from(depotStatements)
    .where(and(inArray(depotStatements.depotId, [...ids]), gte(depotStatements.statementDate, from)))
    .orderBy(asc(depotStatements.statementDate), asc(depotStatements.observedAt), asc(depotStatements.id));
}

function newestStatements(tx: Transaction, ids: readonly string[]): Promise<StatementRow[]> {
  return tx
    .selectDistinctOn([depotStatements.depotId], statementColumns)
    .from(depotStatements)
    .where(inArray(depotStatements.depotId, [...ids]))
    .orderBy(depotStatements.depotId, ...newestFirst);
}

async function holdingsOf(tx: Transaction, statementIds: readonly number[]): Promise<Map<number, HoldingFigures[]>> {
  if (statementIds.length === 0) return new Map();
  const rows = await tx
    .select(holdingColumns)
    .from(depotHoldings)
    .where(inArray(depotHoldings.statementId, [...new Set(statementIds)]))
    .orderBy(asc(depotHoldings.statementId), asc(depotHoldings.position));
  const grouped = groupBy(rows, (row) => row.statementId);
  return new Map([...grouped].map(([statementId, holdings]) => [statementId, holdings.map(({ statementId: _, ...holding }) => holding)]));
}

export class PostgresNetWorthReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  accounts(userId: string, since: string): Promise<readonly AccountFigures[]> {
    return this.#db.transaction((tx) => accountFiguresIn(tx, userId, since), snapshotRead);
  }

  depots(userId: string, since: string): Promise<readonly DepotFigures[]> {
    return this.#db.transaction((tx) => depotFiguresIn(tx, userId, since), snapshotRead);
  }
}

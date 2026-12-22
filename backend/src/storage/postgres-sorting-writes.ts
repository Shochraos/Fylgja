import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { SortingDecisions } from '../categories/sorting-decisions';
import type { SortingModel } from '../categories/sorting-kinds';
import type { Database, Transaction } from './database';
import { type LockedSorting, lockSorting } from './postgres-sorting-locks';
import { type SortingScope, sortingEnabled } from './postgres-sorting-reads';
import { requireReadCommitted } from './read-committed';
import { bookingCategories, bookings, categoryRefusals, categorySorting, categorySuggestions } from './schema';
import { isUuid } from './uuid-text';

const readCommitted = { isolationLevel: 'read committed' } as const;

const rowsPerStatement = 1000;

const storeLockTimeoutMs = 10_000;

function* batchesOf<T>(rows: readonly T[]): Generator<readonly T[]> {
  for (let start = 0; start < rows.length; start += rowsPerStatement) yield rows.slice(start, start + rowsPerStatement);
}

async function suggestedBookings(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: categorySuggestions.bookingId })
    .from(categorySuggestions)
    .where(eq(categorySuggestions.userId, userId));
  return rows.map(({ id }) => id);
}

/**
 * Locks, by ID, those of the bookings that still exist on the locked accounts and are not refused. Returns the ones without
 * a category: a choice that the user made since the run has read stays.
 */
async function lockOpenBookings(
  tx: Transaction,
  userId: string,
  { accountIds }: LockedSorting,
  bookingIds: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const open = new Set<string>();
  for (const ids of batchesOf([...bookingIds].sort())) {
    const rows = await tx
      .select({ id: bookings.id, categoryId: bookingCategories.categoryId })
      .from(bookings)
      .leftJoin(bookingCategories, and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId)))
      .leftJoin(categoryRefusals, and(eq(categoryRefusals.bookingId, bookings.id), eq(categoryRefusals.userId, userId)))
      .where(and(inArray(bookings.id, [...ids]), inArray(bookings.accountId, [...accountIds]), isNull(categoryRefusals.bookingId)))
      .orderBy(asc(bookings.id))
      .for('key share', { of: bookings });
    for (const { id, categoryId } of rows) if (categoryId === null) open.add(id);
  }
  return open;
}

async function insertAssignments(tx: Transaction, userId: string, chosen: SortingDecisions['set']): Promise<number> {
  let inserted = 0;
  for (const batch of batchesOf(chosen)) {
    const rows = await tx
      .insert(bookingCategories)
      .values(batch.map((row) => ({ ...row, userId })))
      .onConflictDoNothing()
      .returning({ id: bookingCategories.bookingId });
    inserted += rows.length;
  }
  return inserted;
}

async function replaceSuggestions(tx: Transaction, userId: string, suggested: SortingDecisions['suggested']): Promise<number> {
  await tx.delete(categorySuggestions).where(eq(categorySuggestions.userId, userId));
  let inserted = 0;
  for (const batch of batchesOf(suggested)) {
    const rows = await tx
      .insert(categorySuggestions)
      .values(batch.map((row) => ({ ...row, userId })))
      .onConflictDoNothing()
      .returning({ id: categorySuggestions.bookingId });
    inserted += rows.length;
  }
  return inserted;
}

export interface SortingWritesOptions {
  readonly lockTimeoutMs?: number;
}

export class PostgresSortingWrites {
  readonly #db: Database;
  readonly #lockTimeoutMs: number;

  constructor(db: Database, { lockTimeoutMs = storeLockTimeoutMs }: SortingWritesOptions = {}) {
    this.#db = db;
    this.#lockTimeoutMs = lockTimeoutMs;
  }

  /**
   * Stores what a run decided, as far as its bookings and categories still exist and the bookings are still open, in place
   * of all earlier suggestions. While the user has switched sorting off, a sync stores nothing and a run for older bookings
   * no suggestions. Null as the model's outcome keeps the last one. Throws when it has to wait too long for a lock.
   */
  async store(
    rawUserId: string,
    scope: SortingScope,
    decisions: SortingDecisions,
    model: SortingModel | null,
    at: Date,
  ): Promise<'done' | 'off' | 'userMissing'> {
    if (!isUuid(rawUserId)) return 'userMissing';
    const userId = rawUserId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      // The runs of all users go one after another, so a run gives up rather than wait for one locked row.
      await tx.execute(sql`select set_config('lock_timeout', ${`${this.#lockTimeoutMs}ms`}, true)`);
      const locked = await lockSorting(tx, userId);
      if (locked === undefined) return 'userMissing';
      const enabled = await sortingEnabled(tx, userId);
      if (!enabled && scope.kind === 'sync') return 'off';
      const set = decisions.set.map((row) => ({ ...row, categoryId: row.categoryId.toLowerCase() }));
      const suggested = enabled ? decisions.suggested.map((row) => ({ ...row, categoryId: row.categoryId.toLowerCase() })) : [];
      const involved = new Set(await suggestedBookings(tx, userId));
      for (const { bookingId } of [...set, ...suggested]) involved.add(bookingId);
      const open = await lockOpenBookings(tx, userId, locked, involved);
      const isLeft = (row: SortingDecisions['suggested'][number]) => open.has(row.bookingId) && locked.categoryIds.has(row.categoryId);
      const run = {
        ranAt: at,
        ...(model === null ? {} : { model }),
        setCount: await insertAssignments(tx, userId, set.filter(isLeft)),
        suggestedCount: await replaceSuggestions(tx, userId, suggested.filter(isLeft)),
      };
      await tx
        .insert(categorySorting)
        .values({ userId, ...run })
        .onConflictDoUpdate({ target: categorySorting.userId, set: run });
      return 'done';
    }, readCommitted);
  }

  /** Switching sorting off takes the user's suggestions away and keeps their automatic categories. */
  async setEnabled(rawUserId: string, enabled: boolean): Promise<'done' | 'userMissing'> {
    if (!isUuid(rawUserId)) return 'userMissing';
    const userId = rawUserId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      if ((await lockSorting(tx, userId)) === undefined) return 'userMissing';
      await tx.insert(categorySorting).values({ userId, enabled }).onConflictDoUpdate({ target: categorySorting.userId, set: { enabled } });
      if (!enabled) await tx.delete(categorySuggestions).where(eq(categorySuggestions.userId, userId));
      return 'done';
    }, readCommitted);
  }
}

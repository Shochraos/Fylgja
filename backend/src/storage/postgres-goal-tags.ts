import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { goalTakes } from '../goals/goal-fit';
import type { Database, Transaction } from './database';
import { lockBookingOwnership, lockOwnedBookings } from './postgres-booking-locks';
import { lockGoalsForTagging, lockUser } from './postgres-goal-locks';
import { requireReadCommitted } from './read-committed';
import { goalBookings, goalRejections } from './schema';
import { isUuid } from './uuid-text';

export type TagResult = 'done' | 'userMissing' | 'notFound' | 'goalMismatch';

const readCommitted = { isolationLevel: 'read committed' } as const;

function tagsOn(userId: string, bookingIds: readonly string[]) {
  return and(eq(goalBookings.userId, userId), inArray(goalBookings.bookingId, [...bookingIds]));
}

async function lockTags(tx: Transaction, userId: string, bookingIds: readonly string[]): Promise<void> {
  await tx
    .select({ id: goalBookings.bookingId })
    .from(goalBookings)
    .where(tagsOn(userId, bookingIds))
    .orderBy(asc(goalBookings.bookingId))
    .for('update');
}

/** Remembers, for every tag that leaves its goal, that the booking does not belong there. */
async function rejectLeft(tx: Transaction, userId: string, bookingIds: readonly string[], goalId: string | null): Promise<void> {
  const left = and(tagsOn(userId, bookingIds), goalId === null ? undefined : ne(goalBookings.goalId, goalId));
  await tx
    .insert(goalRejections)
    .select(
      tx
        .select({ goalId: goalBookings.goalId, bookingId: goalBookings.bookingId, userId: goalBookings.userId })
        .from(goalBookings)
        .where(left),
    )
    .onConflictDoNothing();
}

async function tagByHand(tx: Transaction, userId: string, bookingIds: readonly string[], goalId: string): Promise<void> {
  await tx
    .insert(goalBookings)
    .values(bookingIds.map((bookingId) => ({ userId, bookingId, goalId, source: 'user' as const })))
    .onConflictDoUpdate({
      target: [goalBookings.userId, goalBookings.bookingId],
      set: { goalId: sql`excluded.goal_id`, source: sql`excluded.source` },
    });
  await tx.delete(goalRejections).where(and(eq(goalRejections.goalId, goalId), inArray(goalRejections.bookingId, [...bookingIds])));
}

export class PostgresGoalTags {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /**
   * Tags the bookings to the goal as the user's own choice, or takes them off their goals when it is null; all or none.
   * Locking the user's row `for no key update` runs the tag writes of one user one after another, so each sees the goals
   * that the bookings leave.
   */
  async tag(rawUserId: string, bookingIds: readonly string[], rawGoalId: string | null): Promise<TagResult> {
    if (!isUuid(rawUserId)) return 'userMissing';
    if (rawGoalId !== null && !isUuid(rawGoalId)) return 'notFound';
    const userId = rawUserId.toLowerCase();
    const goalId = rawGoalId === null ? null : rawGoalId.toLowerCase();
    const ids = [...new Set(bookingIds)].sort();
    if (ids.length === 0) return 'notFound';
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      if (!(await lockUser(tx, userId, 'no key update'))) return 'userMissing';
      await lockBookingOwnership(tx, userId, ids);
      const goal = await lockGoalsForTagging(tx, userId, goalId, ids);
      const owned = await lockOwnedBookings(tx, userId, ids);
      if (owned.length !== ids.length || (goalId !== null && goal === undefined)) return 'notFound';
      if (goal !== undefined && !owned.every((booking) => goalTakes(goal, booking))) return 'goalMismatch';
      await lockTags(tx, userId, ids);
      await rejectLeft(tx, userId, ids, goalId);
      if (goalId === null) await tx.delete(goalBookings).where(tagsOn(userId, ids));
      else await tagByHand(tx, userId, ids, goalId);
      return 'done';
    }, readCommitted);
  }
}

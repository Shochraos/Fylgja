import { and, inArray } from 'drizzle-orm';
import type { AutomaticTagSource } from '../goals/goal-kinds';
import type { GoalRejection, RuleTag } from '../goals/goal-rule';
import type { Transaction } from './database';
import { goalBookings, goalRejections } from './schema';

const tagsPerInsert = 1000;

const bookingsPerRead = 1000;

/** The rejections of the goals and bookings that match; a user can have very many others, which no run can use. */
export async function rejectionsAmong(tx: Transaction, matches: readonly RuleTag[]): Promise<GoalRejection[]> {
  const goalIds = [...new Set(matches.map(({ goalId }) => goalId))];
  const bookingIds = [...new Set(matches.map(({ bookingId }) => bookingId))];
  const rejected: GoalRejection[] = [];
  for (let start = 0; start < bookingIds.length; start += bookingsPerRead) {
    const rows = await tx
      .select({ goalId: goalRejections.goalId, bookingId: goalRejections.bookingId })
      .from(goalRejections)
      .where(
        and(inArray(goalRejections.goalId, goalIds), inArray(goalRejections.bookingId, bookingIds.slice(start, start + bookingsPerRead))),
      );
    for (const row of rows) rejected.push(row);
  }
  return rejected;
}

/** Stores the tags of bookings that have none yet, and returns those it stored. */
export async function insertAutomaticTags(
  tx: Transaction,
  userId: string,
  tags: readonly RuleTag[],
  source: AutomaticTagSource,
): Promise<readonly RuleTag[]> {
  const inserted: RuleTag[] = [];
  for (let start = 0; start < tags.length; start += tagsPerInsert) {
    const rows = await tx
      .insert(goalBookings)
      .values(tags.slice(start, start + tagsPerInsert).map((tag) => ({ ...tag, userId, source })))
      .onConflictDoNothing()
      .returning({ bookingId: goalBookings.bookingId, goalId: goalBookings.goalId });
    for (const row of rows) inserted.push(row);
  }
  return inserted;
}

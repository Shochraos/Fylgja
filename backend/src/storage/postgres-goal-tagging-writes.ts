import { takesBookings } from '../goals/goal-fit';
import { type RuleTag, ruleTags } from '../goals/goal-rule';
import { mayTag, readyGoals } from '../goals/tagging-places';
import type { Database } from './database';
import { type LockTimeoutOptions, limitLockWaits, runLockTimeoutMs } from './lock-timeout';
import { insertAutomaticTags, rejectionsAmong } from './postgres-automatic-goal-tags';
import { lockBookingOwnership, lockOwnedBookings } from './postgres-booking-locks';
import { lockGoals, lockUser } from './postgres-goal-locks';
import { handTagsIn } from './postgres-goal-reads';
import { requireReadCommitted } from './read-committed';
import { isUuid } from './uuid-text';

const readCommitted = { isolationLevel: 'read committed' } as const;

export class PostgresGoalTaggingWrites {
  readonly #db: Database;
  readonly #lockTimeoutMs: number;

  constructor(db: Database, { lockTimeoutMs = runLockTimeoutMs }: LockTimeoutOptions = {}) {
    this.#db = db;
    this.#lockTimeoutMs = lockTimeoutMs;
  }

  /**
   * Stores the model's tags as far as the model may still set them and returns those it stored. The locks are those of a tag
   * write, so what the user did since the run has read counts: a booking they tagged or took off the goal, a goal they
   * archived, and the tags of their own that let the model tag for a goal. Throws when it has to wait too long for a lock.
   */
  async store(rawUserId: string, tags: readonly RuleTag[]): Promise<readonly RuleTag[]> {
    if (!isUuid(rawUserId) || tags.length === 0) return [];
    const userId = rawUserId.toLowerCase();
    const bookingIds = [...new Set(tags.map(({ bookingId }) => bookingId))].sort();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      await limitLockWaits(tx, this.#lockTimeoutMs);
      if (!(await lockUser(tx, userId))) return [];
      await lockBookingOwnership(tx, userId, bookingIds);
      const goals = (await lockGoals(tx, userId)).filter(takesBookings);
      const owned = new Map((await lockOwnedBookings(tx, userId, bookingIds)).map((booking) => [booking.id, booking]));
      const ready = new Map(readyGoals(goals, await handTagsIn(tx, userId, goals)).map((each) => [each.goal.id, each]));
      const allowed = tags.filter(({ bookingId, goalId }) => {
        const [goal, booking] = [ready.get(goalId), owned.get(bookingId)];
        return goal !== undefined && booking !== undefined && mayTag(goal, booking);
      });
      return insertAutomaticTags(tx, userId, ruleTags(allowed, await rejectionsAmong(tx, allowed)), 'model');
    }, readCommitted);
  }
}

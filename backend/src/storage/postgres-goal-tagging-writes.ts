import { sql } from 'drizzle-orm';
import { goalTakes } from '../goals/goal-fit';
import { type RuleTag, ruleTags } from '../goals/goal-rule';
import type { Database } from './database';
import { insertAutomaticTags, rejectionsAmong } from './postgres-automatic-goal-tags';
import { lockBookingOwnership, lockOwnedBookings } from './postgres-booking-locks';
import { lockGoals, lockUser } from './postgres-goal-locks';
import { requireReadCommitted } from './read-committed';
import { isUuid } from './uuid-text';

const readCommitted = { isolationLevel: 'read committed' } as const;

const storeLockTimeoutMs = 10_000;

export interface GoalTaggingWritesOptions {
  readonly lockTimeoutMs?: number;
}

export class PostgresGoalTaggingWrites {
  readonly #db: Database;
  readonly #lockTimeoutMs: number;

  constructor(db: Database, { lockTimeoutMs = storeLockTimeoutMs }: GoalTaggingWritesOptions = {}) {
    this.#db = db;
    this.#lockTimeoutMs = lockTimeoutMs;
  }

  /**
   * Stores the model's tags as far as they still hold and returns those it stored. The locks are those of a tag write, so
   * what the user did since the run has read stays: a booking they tagged, one they took off the goal, a goal they archived.
   * Throws when it has to wait too long for a lock.
   */
  async store(rawUserId: string, tags: readonly RuleTag[]): Promise<readonly RuleTag[]> {
    if (!isUuid(rawUserId) || tags.length === 0) return [];
    const userId = rawUserId.toLowerCase();
    const bookingIds = [...new Set(tags.map(({ bookingId }) => bookingId))].sort();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      // The runs of all users go one after another, so a run gives up rather than wait for one locked row.
      await tx.execute(sql`select set_config('lock_timeout', ${`${this.#lockTimeoutMs}ms`}, true)`);
      if (!(await lockUser(tx, userId))) return [];
      await lockBookingOwnership(tx, userId, bookingIds);
      const goals = new Map((await lockGoals(tx, userId)).map((goal) => [goal.id, goal]));
      const owned = new Map((await lockOwnedBookings(tx, userId, bookingIds)).map((booking) => [booking.id, booking]));
      const fitting = tags.filter(({ bookingId, goalId }) => {
        const [goal, booking] = [goals.get(goalId), owned.get(bookingId)];
        return goal !== undefined && booking !== undefined && goalTakes(goal, booking);
      });
      return insertAutomaticTags(tx, userId, ruleTags(fitting, await rejectionsAmong(tx, fitting)), 'model');
    }, readCommitted);
  }
}

import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';
import { takesBookings } from '../goals/goal-fit';
import { goalMatches, type KnownPayment, knownPayments, type RuleCandidate, ruleTags } from '../goals/goal-rule';
import { earliestDay } from '../goals/saved-amounts';
import type { Database, Transaction } from './database';
import { type LockTimeoutOptions, limitLockWaits, runLockTimeoutMs } from './lock-timeout';
import { insertAutomaticTags, rejectionsAmong } from './postgres-automatic-goal-tags';
import { lockBookingOwnership, ownerOf } from './postgres-booking-locks';
import { lockGoals, lockUser } from './postgres-goal-locks';
import { taggedBookingsIn } from './postgres-goal-reads';
import { requireReadCommitted } from './read-committed';
import { accountAccess, accounts, bookings, goalBookings } from './schema';
import { isUuid } from './uuid-text';

export type MatchResult = { readonly tagged: number } | 'userMissing' | 'notFound' | 'goalMismatch';

const readCommitted = { isolationLevel: 'read committed' } as const;

/** The user's untagged bookings on the accounts of the known payments, from the first hand-made tag of any of them on. */
function untaggedBookings(tx: Transaction, userId: string, known: readonly KnownPayment[], since: string): Promise<RuleCandidate[]> {
  return tx
    .select({
      id: bookings.id,
      accountId: bookings.accountId,
      currency: bookings.currency,
      day: bookings.bookingDate,
      amountMinor: bookings.amountMinor,
      counterparty: bookings.counterparty,
      description: bookings.description,
    })
    .from(bookings)
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, bookings.accountId), ownerOf(userId)))
    .leftJoin(goalBookings, and(eq(goalBookings.bookingId, bookings.id), eq(goalBookings.userId, userId)))
    .where(
      and(
        inArray(
          bookings.accountId,
          known.map(({ accountId }) => accountId),
        ),
        gte(bookings.bookingDate, since),
        isNull(goalBookings.bookingId),
      ),
    )
    .orderBy(asc(bookings.id));
}

export class PostgresGoalRule {
  readonly #db: Database;
  readonly #lockTimeoutMs: number;

  constructor(db: Database, { lockTimeoutMs = runLockTimeoutMs }: LockTimeoutOptions = {}) {
    this.#db = db;
    this.#lockTimeoutMs = lockTimeoutMs;
  }

  /**
   * Tags the bookings that the rule finds for one of the user's goals, or for all of them when it is null. Every goal of
   * the user takes part either way, so a booking that two goals match stays untagged. Locking the user's row `for no key
   * update` keeps a tag write from changing the tags or rejections that the rule has read. The candidates need no lock,
   * because only an account's deletion removes bookings and the accounts are locked. Throws when it has to wait too long for a
   * lock.
   */
  async match(rawUserId: string, rawGoalId: string | null): Promise<MatchResult> {
    if (!isUuid(rawUserId)) return 'userMissing';
    if (rawGoalId !== null && !isUuid(rawGoalId)) return 'notFound';
    const userId = rawUserId.toLowerCase();
    const goalId = rawGoalId === null ? null : rawGoalId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      await limitLockWaits(tx, this.#lockTimeoutMs);
      if (!(await lockUser(tx, userId))) return 'userMissing';
      const tagged = tx.select({ id: goalBookings.bookingId }).from(goalBookings).where(eq(goalBookings.userId, userId));
      await lockBookingOwnership(tx, userId, tagged);
      const goals = await lockGoals(tx, userId);
      if (goalId !== null) {
        const goal = goals.find(({ id }) => id === goalId);
        if (goal === undefined) return 'notFound';
        if (!takesBookings(goal)) return 'goalMismatch';
      }
      const handTagged = (await taggedBookingsIn(tx, userId)).filter(({ source }) => source === 'user');
      const known = knownPayments(goals, handTagged);
      const [first, ...others] = known.map(({ firstDay }) => firstDay);
      if (first === undefined) return { tagged: 0 };
      const matches = goalMatches(known, await untaggedBookings(tx, userId, known, earliestDay(first, others)));
      const found = ruleTags(matches, await rejectionsAmong(tx, matches));
      const chosen = goalId === null ? found : found.filter((tag) => tag.goalId === goalId);
      return { tagged: (await insertAutomaticTags(tx, userId, chosen, 'rule')).length };
    }, readCommitted);
  }

  /** The owners of the accounts that the bank login syncs. */
  async ownersOn(loginId: string): Promise<readonly string[]> {
    if (!isUuid(loginId)) return [];
    const rows = await this.#db
      .selectDistinct({ id: accountAccess.userId })
      .from(accountAccess)
      .innerJoin(accounts, eq(accounts.id, accountAccess.accountId))
      .where(and(eq(accounts.loginId, loginId.toLowerCase()), eq(accountAccess.role, 'owner')))
      .orderBy(asc(accountAccess.userId));
    return rows.map(({ id }) => id);
  }
}

import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';
import { takesBookings } from '../goals/goal-fit';
import {
  type GoalRejection,
  goalMatches,
  type KnownPayment,
  knownPayments,
  type RuleCandidate,
  type RuleTag,
  ruleTags,
} from '../goals/goal-rule';
import { earliestDay } from '../goals/saved-amounts';
import type { Database, Transaction } from './database';
import { lockBookingOwnership, ownerOf } from './postgres-booking-locks';
import { lockGoals, lockUser } from './postgres-goal-locks';
import { taggedBookingsIn } from './postgres-goal-reads';
import { requireReadCommitted } from './read-committed';
import { accountAccess, accounts, bookings, goalBookings, goalRejections } from './schema';
import { isUuid } from './uuid-text';

export type MatchResult = { readonly tagged: number } | 'userMissing' | 'notFound' | 'goalMismatch';

const readCommitted = { isolationLevel: 'read committed' } as const;

const tagsPerInsert = 1000;

const bookingsPerRead = 1000;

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

/** The rejections of the goals and bookings that match; a user can have very many others, which the rule cannot use. */
async function rejectionsAmong(tx: Transaction, matches: readonly RuleTag[]): Promise<GoalRejection[]> {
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

async function insertRuleTags(tx: Transaction, userId: string, tags: readonly RuleTag[]): Promise<number> {
  let inserted = 0;
  for (let start = 0; start < tags.length; start += tagsPerInsert) {
    const rows = await tx
      .insert(goalBookings)
      .values(tags.slice(start, start + tagsPerInsert).map((tag) => ({ ...tag, userId, source: 'rule' as const })))
      .onConflictDoNothing()
      .returning({ id: goalBookings.bookingId });
    inserted += rows.length;
  }
  return inserted;
}

export class PostgresGoalRule {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /**
   * Tags the bookings that the rule finds for one of the user's goals, or for all of them when it is null. Every goal of
   * the user takes part either way, so a booking that two goals match stays untagged. Locking the user's row `for no key
   * update` keeps a tag write from changing the tags or rejections that the rule has read. The candidates need no lock,
   * because only an account's deletion removes bookings and the accounts are locked.
   */
  async match(rawUserId: string, rawGoalId: string | null): Promise<MatchResult> {
    if (!isUuid(rawUserId)) return 'userMissing';
    if (rawGoalId !== null && !isUuid(rawGoalId)) return 'notFound';
    const userId = rawUserId.toLowerCase();
    const goalId = rawGoalId === null ? null : rawGoalId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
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
      return { tagged: await insertRuleTags(tx, userId, goalId === null ? found : found.filter((tag) => tag.goalId === goalId)) };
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

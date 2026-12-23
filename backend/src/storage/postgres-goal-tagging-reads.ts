import { and, desc, eq, exists, gte, isNull, sql } from 'drizzle-orm';
import { takesBookings } from '../goals/goal-fit';
import type { HandTag, RuleGoal } from '../goals/goal-rule';
import { earliestDay } from '../goals/saved-amounts';
import type { UntaggedBooking } from '../goals/tagged-payments';
import { type ReadyGoal, readyGoals } from '../goals/tagging-places';
import type { Database, Transaction } from './database';
import { ownerOf } from './postgres-booking-locks';
import { taggedBookingsIn } from './postgres-goal-reads';
import { accountAccess, bookings, goalBookings, goalRejections, savingsGoals } from './schema';
import { isUuid } from './uuid-text';

/** What a run decides on, for the goals that the user has shown the model often enough. */
export interface GoalTaggingInput {
  readonly ready: readonly ReadyGoal[];
  /** The hand-made tags of all goals that take bookings. */
  readonly handTagged: readonly HandTag[];
  /** The newest first. */
  readonly untagged: readonly UntaggedBooking[];
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

const nothingToTag: GoalTaggingInput = { ready: [], handTagged: [], untagged: [] };

const yearsBack = 2;

/** The first day of the month two years before the day's month. */
function lookBackFrom(today: string): string {
  return `${Number(today.slice(0, 4)) - yearsBack}${today.slice(4, 7)}-01`;
}

function goalsIn(tx: Transaction, userId: string): Promise<RuleGoal[]> {
  return tx
    .select({
      id: savingsGoals.id,
      kind: savingsGoals.kind,
      currency: savingsGoals.currency,
      accountId: savingsGoals.accountId,
      archived: sql<boolean>`${savingsGoals.archivedAt} is not null`,
    })
    .from(savingsGoals)
    .where(eq(savingsGoals.userId, userId));
}

/** The user's booked bookings that no goal has, on accounts they own, the newest first. */
function untaggedSince(tx: Transaction, userId: string, since: string): Promise<UntaggedBooking[]> {
  const rejection = tx
    .select({ one: sql`1` })
    .from(goalRejections)
    .where(and(eq(goalRejections.bookingId, bookings.id), eq(goalRejections.userId, userId)));
  return tx
    .select({
      id: bookings.id,
      accountId: bookings.accountId,
      currency: bookings.currency,
      day: bookings.bookingDate,
      amountMinor: bookings.amountMinor,
      counterparty: bookings.counterparty,
      description: bookings.description,
      takenOff: sql<boolean>`${exists(rejection)}`,
    })
    .from(bookings)
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, bookings.accountId), ownerOf(userId)))
    .leftJoin(goalBookings, and(eq(goalBookings.bookingId, bookings.id), eq(goalBookings.userId, userId)))
    .where(and(gte(bookings.bookingDate, since), isNull(goalBookings.bookingId)))
    .orderBy(desc(bookings.bookingDate), sql`${bookings.id} collate "C" desc`);
}

export class PostgresGoalTaggingReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** What a run decides on. Without a goal that the model may tag for, it reads no bookings but the tagged ones. */
  async input(rawUserId: string, today: string): Promise<GoalTaggingInput> {
    if (!isUuid(rawUserId)) return nothingToTag;
    const userId = rawUserId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      const goals = (await goalsIn(tx, userId)).filter(takesBookings);
      if (goals.length === 0) return nothingToTag;
      const taking = new Set(goals.map(({ id }) => id));
      const handTagged = (await taggedBookingsIn(tx, userId)).filter(({ source, goalId }) => source === 'user' && taking.has(goalId));
      const ready = readyGoals(goals, handTagged);
      if (ready.length === 0) return nothingToTag;
      const since = earliestDay(
        lookBackFrom(today),
        handTagged.map(({ day }) => day),
      );
      return { ready, handTagged, untagged: await untaggedSince(tx, userId, since) };
    }, snapshotRead);
  }
}

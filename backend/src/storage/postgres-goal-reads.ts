import { and, asc, count, desc, eq, or, sql } from 'drizzle-orm';
import { takesBookings } from '../goals/goal-fit';
import type { GoalKind, TagSource } from '../goals/goal-kinds';
import { figuresSince } from '../goals/goal-progress';
import type { KeyedBooking } from '../payments/payment-key';
import type { Database, Transaction } from './database';
import { accountDisplayName } from './item-display-name';
import { ownerOf } from './postgres-booking-locks';
import { ownGoal } from './postgres-goal-locks';
import { type ManualFigures, manualFiguresIn } from './postgres-manual-reads';
import { type AccountFigures, accountFiguresIn } from './postgres-net-worth-reads';
import { accountAccess, accounts, bookingCategories, bookings, goalBookings, savingsGoals } from './schema';

export interface GoalRecord {
  readonly id: string;
  readonly name: string;
  readonly kind: GoalKind;
  readonly currency: string;
  readonly targetMinor: bigint;
  readonly targetDay: string | null;
  readonly startingMinor: bigint;
  readonly createdDay: string;
  readonly archived: boolean;
  readonly accountId: string | null;
  readonly manualAccountId: string | null;
}

export interface TaggedBooking extends KeyedBooking {
  readonly goalId: string;
  readonly source: TagSource;
  readonly day: string;
}

/** Everything the goals of one user are figured from, from one database snapshot. */
export interface GoalSnapshot {
  readonly goals: readonly GoalRecord[];
  readonly tagged: readonly TaggedBooking[];
  readonly accounts: readonly AccountFigures[];
  readonly manual: readonly ManualFigures[];
}

export interface GoalBooking {
  readonly id: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly description: string | null;
  readonly categoryId: string | null;
  readonly source: TagSource;
}

export interface GoalBookingPage {
  readonly bookings: readonly GoalBooking[];
  readonly total: number;
}

export interface GoalBookingQuery {
  readonly limit: number;
  readonly page: number;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

const archived = sql<boolean>`${savingsGoals.archivedAt} is not null`;

function goalsOf(tx: Transaction, userId: string): Promise<GoalRecord[]> {
  return tx
    .select({
      id: savingsGoals.id,
      name: savingsGoals.name,
      kind: savingsGoals.kind,
      currency: savingsGoals.currency,
      targetMinor: savingsGoals.targetMinor,
      targetDay: savingsGoals.targetDay,
      startingMinor: savingsGoals.startingMinor,
      createdDay: savingsGoals.createdDay,
      archived,
      accountId: savingsGoals.accountId,
      manualAccountId: savingsGoals.manualAccountId,
    })
    .from(savingsGoals)
    .where(eq(savingsGoals.userId, userId))
    .orderBy(archived, sql`lower(${savingsGoals.name})`, asc(savingsGoals.id));
}

/** The tags that count: the user's own, and for a goal on one account only those on it. */
function countedTags(userId: string) {
  return and(eq(goalBookings.userId, userId), or(eq(savingsGoals.kind, 'elsewhere'), eq(bookings.accountId, savingsGoals.accountId)));
}

/** The user's tagged bookings on accounts they own. */
export function taggedBookingsIn(tx: Transaction, userId: string): Promise<TaggedBooking[]> {
  return tx
    .select({
      goalId: goalBookings.goalId,
      source: goalBookings.source,
      day: bookings.bookingDate,
      accountId: bookings.accountId,
      amountMinor: bookings.amountMinor,
      counterparty: bookings.counterparty,
      description: bookings.description,
    })
    .from(goalBookings)
    .innerJoin(savingsGoals, eq(savingsGoals.id, goalBookings.goalId))
    .innerJoin(bookings, eq(bookings.id, goalBookings.bookingId))
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, bookings.accountId), ownerOf(userId)))
    .where(countedTags(userId));
}

/** The bookings that the user tagged by hand to one of these goals. */
export async function handTagsIn(tx: Transaction, userId: string, goals: readonly { readonly id: string }[]): Promise<TaggedBooking[]> {
  const wanted = new Set(goals.map(({ id }) => id));
  return (await taggedBookingsIn(tx, userId)).filter(({ source, goalId }) => source === 'user' && wanted.has(goalId));
}

async function snapshotIn(tx: Transaction, userId: string, today: string): Promise<GoalSnapshot> {
  const goals = await goalsOf(tx, userId);
  if (goals.length === 0) return { goals, tagged: [], accounts: [], manual: [] };
  const onBalance = goals.filter((goal) => goal.kind === 'balance');
  const since = figuresSince(
    today,
    onBalance.map((goal) => goal.createdDay),
  );
  const accounts = await accountFiguresIn(tx, userId, since);
  const manual = await manualFiguresIn(tx, userId, since);
  return { goals, tagged: await taggedBookingsIn(tx, userId), accounts, manual: manual.accounts };
}

async function bookingCount(tx: Transaction, userId: string, goalId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(goalBookings)
    .innerJoin(savingsGoals, eq(savingsGoals.id, goalBookings.goalId))
    .innerJoin(bookings, eq(bookings.id, goalBookings.bookingId))
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, bookings.accountId), ownerOf(userId)))
    .where(and(countedTags(userId), eq(goalBookings.goalId, goalId)));
  return row?.n ?? 0;
}

function bookingRows(tx: Transaction, userId: string, goalId: string, { limit, page }: GoalBookingQuery): Promise<GoalBooking[]> {
  return tx
    .select({
      id: bookings.id,
      accountId: bookings.accountId,
      accountName: accountDisplayName(),
      bookingDate: bookings.bookingDate,
      valueDate: bookings.valueDate,
      amountMinor: bookings.amountMinor,
      currency: bookings.currency,
      description: bookings.description,
      categoryId: bookingCategories.categoryId,
      source: goalBookings.source,
    })
    .from(goalBookings)
    .innerJoin(savingsGoals, eq(savingsGoals.id, goalBookings.goalId))
    .innerJoin(bookings, eq(bookings.id, goalBookings.bookingId))
    .innerJoin(accounts, eq(accounts.id, bookings.accountId))
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, bookings.accountId), ownerOf(userId)))
    .leftJoin(bookingCategories, and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId)))
    .where(and(countedTags(userId), eq(goalBookings.goalId, goalId)))
    .orderBy(desc(bookings.bookingDate), sql`${bookings.id} collate "C" desc`)
    .limit(limit)
    .offset((page - 1) * limit);
}

export class PostgresGoalReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** The user's goals, active ones first, then by name and ID, with what their figures on `today` need. */
  snapshot(userId: string, today: string): Promise<GoalSnapshot> {
    const user = userId.toLowerCase();
    return this.#db.transaction((tx) => snapshotIn(tx, user, today), snapshotRead);
  }

  /** Whether the user's goal can take bookings now. */
  async taking(rawUserId: string, rawGoalId: string): Promise<'yes' | 'goalMismatch' | 'notFound'> {
    const [goal] = await this.#db
      .select({ kind: savingsGoals.kind, currency: savingsGoals.currency, accountId: savingsGoals.accountId, archived })
      .from(savingsGoals)
      .where(ownGoal(rawUserId.toLowerCase(), rawGoalId.toLowerCase()));
    if (goal === undefined) return 'notFound';
    return takesBookings(goal) ? 'yes' : 'goalMismatch';
  }

  /** One page of the bookings tagged to the user's goal, newest first. */
  bookings(rawUserId: string, rawGoalId: string, query: GoalBookingQuery): Promise<GoalBookingPage | 'notFound'> {
    const userId = rawUserId.toLowerCase();
    const goalId = rawGoalId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      const [goal] = await tx.select({ id: savingsGoals.id }).from(savingsGoals).where(ownGoal(userId, goalId));
      if (goal === undefined) return 'notFound';
      return { bookings: await bookingRows(tx, userId, goalId, query), total: await bookingCount(tx, userId, goalId) };
    }, snapshotRead);
  }
}

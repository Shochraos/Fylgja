import { and, asc, eq, or, sql } from 'drizzle-orm';
import type { GoalKind, TagSource } from '../goals/goal-kinds';
import { figuresSince } from '../goals/goal-progress';
import type { GroupedBooking } from '../goals/payment-group';
import type { Database, Transaction } from './database';
import { ownerOf } from './postgres-booking-locks';
import { type ManualFigures, manualFiguresIn } from './postgres-manual-reads';
import { type AccountFigures, accountFiguresIn } from './postgres-net-worth-reads';
import { accountAccess, bookings, goalBookings, savingsGoals } from './schema';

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

export interface TaggedBooking extends GroupedBooking {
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

/** The user's tagged bookings on accounts they own; for a goal on one account, only those on it. */
function taggedBookings(tx: Transaction, userId: string): Promise<TaggedBooking[]> {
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
    .where(and(eq(goalBookings.userId, userId), or(eq(savingsGoals.kind, 'elsewhere'), eq(bookings.accountId, savingsGoals.accountId))));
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
  return { goals, tagged: await taggedBookings(tx, userId), accounts, manual: manual.accounts };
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
}

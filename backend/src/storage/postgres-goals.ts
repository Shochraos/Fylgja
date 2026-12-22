import { count, eq } from 'drizzle-orm';
import { accountDay, requireValid } from '../banking/fints/checks';
import { type ChosenAccount, type GoalChangeRefusal, goalChangeRefusal } from '../goals/goal-change';
import { canTarget, type GoalChange, type NewGoal } from '../goals/goal-input';
import { maxGoalsPerUser } from '../goals/goal-kinds';
import type { Database, Transaction } from './database';
import { type LockedGoal, lockChosenAccount, lockGoalForChange, lockGoalForRemoval, ownGoal } from './postgres-goal-locks';
import { requireReadCommitted } from './read-committed';
import { savingsGoals, users } from './schema';
import { isUuid } from './uuid-text';

export type CreateGoalResult = { readonly id: string } | 'userMissing' | 'notFound' | 'dayInvalid' | 'goalLimitReached';

export type ChangeGoalResult = 'done' | 'userMissing' | 'notFound' | GoalChangeRefusal;

export type RemoveGoalResult = 'done' | 'userMissing' | 'notFound';

const readCommitted = { isolationLevel: 'read committed' } as const;

const noAccount = { accountId: null, manualAccountId: null };

async function lockUser(tx: Transaction, userId: string, strength: 'key share' | 'no key update'): Promise<boolean> {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for(strength);
  return user !== undefined;
}

async function goalCount(tx: Transaction, userId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(savingsGoals).where(eq(savingsGoals.userId, userId));
  return row?.n ?? 0;
}

function accountColumns({ source, id }: ChosenAccount) {
  return source === 'bank' ? { ...noAccount, accountId: id } : { ...noAccount, manualAccountId: id };
}

/** What the goal counts, or undefined when it names an account that the user does not own or that its kind does not take. */
async function lockedBasis(tx: Transaction, userId: string, input: NewGoal) {
  if (input.kind === 'elsewhere') return { ...noAccount, currency: input.currency };
  const account = await lockChosenAccount(tx, userId, input.accountId.toLowerCase());
  if (account === undefined || (input.kind === 'account' && account.source === 'manual')) return undefined;
  return { ...accountColumns(account), currency: account.currency };
}

function changedValues(goal: LockedGoal, change: GoalChange, account: ChosenAccount | undefined, at: Date) {
  const { name, targetMinor, targetDay, startingMinor, archived } = change;
  return {
    ...(name === undefined ? {} : { name }),
    ...(targetMinor === undefined ? {} : { targetMinor }),
    ...(targetDay === undefined ? {} : { targetDay }),
    ...(startingMinor === undefined ? {} : { startingMinor }),
    ...(archived === undefined ? {} : { archivedAt: archived ? (goal.archivedAt ?? at) : null }),
    ...(account === undefined ? {} : accountColumns(account)),
  };
}

export class PostgresGoals {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async create(rawUserId: string, input: NewGoal, at: Date): Promise<CreateGoalResult> {
    if (!isUuid(rawUserId)) return 'userMissing';
    const userId = rawUserId.toLowerCase();
    const createdDay = accountDay(at);
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      if (!(await lockUser(tx, userId, 'no key update'))) return 'userMissing';
      if (!canTarget(input.targetDay, createdDay)) return 'dayInvalid';
      const basis = await lockedBasis(tx, userId, input);
      if (basis === undefined) return 'notFound';
      if ((await goalCount(tx, userId)) >= maxGoalsPerUser) return 'goalLimitReached';
      const { kind, name, targetMinor, targetDay } = input;
      const startingMinor = input.kind === 'balance' ? 0n : input.startingMinor;
      const [goal] = await tx
        .insert(savingsGoals)
        .values({ userId, kind, name, targetMinor, targetDay, startingMinor, ...basis, createdDay, createdAt: at })
        .returning({ id: savingsGoals.id });
      requireValid(goal !== undefined, 'stateWriteFailed');
      return goal;
    }, readCommitted);
  }

  async change(rawUserId: string, rawGoalId: string, change: GoalChange, at: Date): Promise<ChangeGoalResult> {
    if (!isUuid(rawUserId)) return 'userMissing';
    if (!isUuid(rawGoalId)) return 'notFound';
    const userId = rawUserId.toLowerCase();
    const goalId = rawGoalId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      if (!(await lockUser(tx, userId, 'key share'))) return 'userMissing';
      const account = change.accountId === undefined ? undefined : await lockChosenAccount(tx, userId, change.accountId.toLowerCase());
      if (change.accountId !== undefined && account === undefined) return 'notFound';
      const goal = await lockGoalForChange(tx, userId, goalId);
      if (goal === undefined) return 'notFound';
      const refusal = goalChangeRefusal(goal, change, account, accountDay(at));
      if (refusal !== undefined) return refusal;
      const values = changedValues(goal, change, account, at);
      if (Object.keys(values).length > 0) await tx.update(savingsGoals).set(values).where(ownGoal(userId, goalId));
      return 'done';
    }, readCommitted);
  }

  async remove(rawUserId: string, rawGoalId: string): Promise<RemoveGoalResult> {
    if (!isUuid(rawUserId)) return 'userMissing';
    if (!isUuid(rawGoalId)) return 'notFound';
    const userId = rawUserId.toLowerCase();
    const goalId = rawGoalId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      if (!(await lockUser(tx, userId, 'key share'))) return 'userMissing';
      if (!(await lockGoalForRemoval(tx, userId, goalId))) return 'notFound';
      await tx.delete(savingsGoals).where(ownGoal(userId, goalId));
      return 'done';
    }, readCommitted);
  }
}

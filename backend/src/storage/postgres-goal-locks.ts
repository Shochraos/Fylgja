import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { ChangedGoal, ChosenAccount } from '../goals/goal-change';
import type { Transaction } from './database';
import { ownerAccess } from './postgres-manual-owner';
import {
  accountAccess,
  accounts,
  bookings,
  goalBookings,
  goalRejections,
  manualAccountAccess,
  manualAccounts,
  savingsGoals,
} from './schema';

export interface LockedGoal extends ChangedGoal {
  readonly archivedAt: Date | null;
}

export function ownGoal(userId: string, goalId: string) {
  return and(eq(savingsGoals.id, goalId), eq(savingsGoals.userId, userId));
}

export function ownerOf(userId: string) {
  return and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner'));
}

async function lockBankAccount(tx: Transaction, userId: string, id: string): Promise<ChosenAccount | undefined> {
  const [account] = await tx.select({ currency: accounts.currency }).from(accounts).where(eq(accounts.id, id)).for('key share');
  if (account === undefined) return undefined;
  const [owner] = await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(and(eq(accountAccess.accountId, id), ownerOf(userId)))
    .for('share');
  return owner === undefined ? undefined : { source: 'bank', id, currency: account.currency };
}

async function lockManualAccount(tx: Transaction, userId: string, id: string): Promise<ChosenAccount | undefined> {
  const [account] = await tx
    .select({ currency: manualAccounts.currency })
    .from(manualAccounts)
    .innerJoin(manualAccountAccess, ownerAccess(userId))
    .where(eq(manualAccounts.id, id))
    .for('key share', { of: manualAccounts });
  return account === undefined ? undefined : { source: 'manual', id, currency: account.currency };
}

/** The bank or manual account with this ID while the user owns it, held so that it neither goes nor changes hands. */
export async function lockChosenAccount(tx: Transaction, userId: string, id: string): Promise<ChosenAccount | undefined> {
  return (await lockBankAccount(tx, userId, id)) ?? (await lockManualAccount(tx, userId, id));
}

export async function lockGoalForChange(tx: Transaction, userId: string, goalId: string): Promise<LockedGoal | undefined> {
  const [goal] = await tx
    .select({
      kind: savingsGoals.kind,
      currency: savingsGoals.currency,
      targetDay: savingsGoals.targetDay,
      archivedAt: savingsGoals.archivedAt,
      ownedAccountId: accountAccess.accountId,
    })
    .from(savingsGoals)
    .leftJoin(accountAccess, and(eq(accountAccess.accountId, savingsGoals.accountId), ownerOf(userId)))
    .where(ownGoal(userId, goalId))
    .for('no key update', { of: savingsGoals });
  return goal;
}

/**
 * Locks everything the goal's deletion removes, parents first. The goal's own account and those of its bookings come before
 * the goal, because removing an account deletes its bookings with their tags and then clears the goal's account.
 */
export async function lockGoalForRemoval(tx: Transaction, userId: string, goalId: string): Promise<boolean> {
  const ownTags = and(eq(goalBookings.goalId, goalId), eq(goalBookings.userId, userId));
  const ownRejections = and(eq(goalRejections.goalId, goalId), eq(goalRejections.userId, userId));
  const tagged = tx.select({ id: goalBookings.bookingId }).from(goalBookings).where(ownTags);
  const rejected = tx.select({ id: goalRejections.bookingId }).from(goalRejections).where(ownRejections);
  const ownAccount = tx.select({ id: savingsGoals.accountId }).from(savingsGoals).where(ownGoal(userId, goalId));
  const bookingAccounts = tx
    .select({ id: bookings.accountId })
    .from(bookings)
    .where(or(inArray(bookings.id, tagged), inArray(bookings.id, rejected)));
  const involved = or(inArray(accounts.id, ownAccount), inArray(accounts.id, bookingAccounts));
  await tx.select({ id: accounts.id }).from(accounts).where(involved).orderBy(asc(accounts.id)).for('key share');
  const involvedAccounts = tx.select({ id: accounts.id }).from(accounts).where(involved);
  await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(and(ownerOf(userId), inArray(accountAccess.accountId, involvedAccounts)))
    .orderBy(asc(accountAccess.accountId))
    .for('share');
  const [goal] = await tx.select({ id: savingsGoals.id }).from(savingsGoals).where(ownGoal(userId, goalId)).for('update');
  if (goal === undefined) return false;
  await tx.select({ id: bookings.id }).from(bookings).where(inArray(bookings.id, tagged)).orderBy(asc(bookings.id)).for('key share');
  await tx.select({ id: goalBookings.bookingId }).from(goalBookings).where(ownTags).orderBy(asc(goalBookings.bookingId)).for('update');
  return true;
}

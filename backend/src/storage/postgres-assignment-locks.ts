import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { accounts, bookingCategories, bookings } from './schema';

function assignmentScope(userId: string, categoryId: string | null) {
  const user = eq(bookingCategories.userId, userId);
  return categoryId === null ? user : and(user, eq(bookingCategories.categoryId, categoryId));
}

export async function lockUserAssignments(tx: Transaction, userId: string, categoryId: string | null): Promise<void> {
  const scope = assignmentScope(userId, categoryId);
  const assigned = tx.select({ id: bookingCategories.bookingId }).from(bookingCategories).where(scope);
  const assignedAccounts = tx.select({ id: bookings.accountId }).from(bookings).where(inArray(bookings.id, assigned));
  await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.id, assignedAccounts))
    .orderBy(asc(accounts.id))
    .for('key share');
  await tx.select({ id: bookings.id }).from(bookings).where(inArray(bookings.id, assigned)).orderBy(asc(bookings.id)).for('key share');
  await tx
    .select({ id: bookingCategories.bookingId })
    .from(bookingCategories)
    .where(scope)
    .orderBy(asc(bookingCategories.bookingId))
    .for('update');
}

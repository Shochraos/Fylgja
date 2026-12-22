import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { accounts, bookingCategories, bookings } from './schema';

/** Locks the user's assignments to one category, their accounts and bookings first. */
export async function lockCategoryAssignments(tx: Transaction, userId: string, categoryId: string): Promise<void> {
  const scope = and(eq(bookingCategories.userId, userId), eq(bookingCategories.categoryId, categoryId));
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

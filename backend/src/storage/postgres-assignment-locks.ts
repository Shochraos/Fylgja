import { and, asc, eq, inArray } from 'drizzle-orm';
import { union } from 'drizzle-orm/pg-core';
import type { Transaction } from './database';
import { accounts, bookingCategories, bookings, categorySuggestions } from './schema';

/**
 * Locks what the deletion of a category removes, the user's assignments to it and then its suggestions, with their accounts
 * and bookings first.
 */
export async function lockCategoryAssignments(tx: Transaction, userId: string, categoryId: string): Promise<void> {
  const assignments = and(eq(bookingCategories.userId, userId), eq(bookingCategories.categoryId, categoryId));
  const suggestions = and(eq(categorySuggestions.userId, userId), eq(categorySuggestions.categoryId, categoryId));
  // One list joined to the bookings: with an `or` of two lists, PostgreSQL scans a long one again for every booking.
  const involved = union(
    tx.select({ id: bookingCategories.bookingId }).from(bookingCategories).where(assignments),
    tx.select({ id: categorySuggestions.bookingId }).from(categorySuggestions).where(suggestions),
  );
  const involvedAccounts = tx.select({ id: bookings.accountId }).from(bookings).where(inArray(bookings.id, involved));
  await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.id, involvedAccounts))
    .orderBy(asc(accounts.id))
    .for('key share');
  await tx.select({ id: bookings.id }).from(bookings).where(inArray(bookings.id, involved)).orderBy(asc(bookings.id)).for('key share');
  await tx
    .select({ id: bookingCategories.bookingId })
    .from(bookingCategories)
    .where(assignments)
    .orderBy(asc(bookingCategories.bookingId))
    .for('update');
  await tx
    .select({ id: categorySuggestions.bookingId })
    .from(categorySuggestions)
    .where(suggestions)
    .orderBy(asc(categorySuggestions.bookingId))
    .for('update');
}

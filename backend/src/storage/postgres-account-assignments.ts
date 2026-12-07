import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { bookingCategories, bookings } from './schema';

export async function removeUserAssignmentsOnAccount(tx: Transaction, userId: string, accountId: string): Promise<void> {
  const assigned = tx.select({ id: bookingCategories.bookingId }).from(bookingCategories).where(eq(bookingCategories.userId, userId));
  const onAccount = tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.accountId, accountId));
  const scope = and(eq(bookingCategories.userId, userId), inArray(bookingCategories.bookingId, onAccount));
  await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.accountId, accountId), inArray(bookings.id, assigned)))
    .orderBy(asc(bookings.id))
    .for('key share');
  await tx
    .select({ id: bookingCategories.bookingId })
    .from(bookingCategories)
    .where(scope)
    .orderBy(asc(bookingCategories.bookingId))
    .for('update');
  await tx.delete(bookingCategories).where(scope);
}

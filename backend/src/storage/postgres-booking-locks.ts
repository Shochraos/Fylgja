import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { accountAccess, accounts, bookings } from './schema';

export function ownerOf(userId: string) {
  return and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner'));
}

/** Locks the accounts of the bookings and then the user's owner rows on them, so that neither an account nor its owner goes. */
export async function lockBookingOwnership(tx: Transaction, userId: string, bookingIds: readonly string[]): Promise<void> {
  const bookingAccounts = tx
    .select({ id: bookings.accountId })
    .from(bookings)
    .where(inArray(bookings.id, [...bookingIds]));
  await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.id, bookingAccounts))
    .orderBy(asc(accounts.id))
    .for('key share');
  await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(and(ownerOf(userId), inArray(accountAccess.accountId, bookingAccounts)))
    .orderBy(asc(accountAccess.accountId))
    .for('share');
}

/** Locks those of the bookings that are on accounts the user owns and returns how many there are. */
export async function lockOwnedBookings(tx: Transaction, userId: string, bookingIds: readonly string[]): Promise<number> {
  const rows = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, bookings.accountId), ownerOf(userId)))
    .where(inArray(bookings.id, [...bookingIds]))
    .orderBy(asc(bookings.id))
    .for('key share', { of: bookings });
  return rows.length;
}

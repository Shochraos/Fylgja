import { and, asc, eq, inArray, type SQLWrapper } from 'drizzle-orm';
import type { KeyedBooking } from '../payments/payment-key';
import type { Transaction } from './database';
import { accountAccess, accounts, bookings } from './schema';

export function ownerOf(userId: string) {
  return and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner'));
}

/**
 * Locks the accounts of the bookings, given by ID or as a query for their IDs, and then the user's owner rows on them, so
 * that neither an account nor its owner goes. Accounts that the user does not own stay unlocked.
 */
export async function lockBookingOwnership(tx: Transaction, userId: string, bookingIds: readonly string[] | SQLWrapper): Promise<void> {
  const bookingAccounts = tx
    .select({ id: bookings.accountId })
    .from(bookings)
    .where(inArray(bookings.id, 'getSQL' in bookingIds ? bookingIds : [...bookingIds]));
  await tx
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, accounts.id), ownerOf(userId)))
    .where(inArray(accounts.id, bookingAccounts))
    .orderBy(asc(accounts.id))
    .for('key share', { of: accounts });
  await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(and(ownerOf(userId), inArray(accountAccess.accountId, bookingAccounts)))
    .orderBy(asc(accountAccess.accountId))
    .for('share');
}

export interface OwnedBooking extends KeyedBooking {
  readonly id: string;
  readonly currency: string;
  readonly day: string;
}

/** Locks and returns those of the bookings that are on accounts the user owns. */
export function lockOwnedBookings(tx: Transaction, userId: string, bookingIds: readonly string[]): Promise<OwnedBooking[]> {
  return tx
    .select({
      id: bookings.id,
      accountId: bookings.accountId,
      currency: bookings.currency,
      day: bookings.bookingDate,
      amountMinor: bookings.amountMinor,
      counterparty: bookings.counterparty,
      description: bookings.description,
    })
    .from(bookings)
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, bookings.accountId), ownerOf(userId)))
    .where(inArray(bookings.id, [...bookingIds]))
    .orderBy(asc(bookings.id))
    .for('key share', { of: bookings });
}

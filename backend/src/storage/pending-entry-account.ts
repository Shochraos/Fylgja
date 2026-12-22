import { and, eq, isNotNull } from 'drizzle-orm';
import { accounts, pendingBookings } from './schema';

/**
 * Joins a pending entry to its account while a bank login syncs that account. Without a login no sync replaces the
 * stored entries any more, so they no longer count anywhere.
 */
export function syncedPendingAccount() {
  return and(eq(accounts.id, pendingBookings.accountId), isNotNull(accounts.loginId));
}

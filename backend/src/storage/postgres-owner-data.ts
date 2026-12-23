import { and, asc, eq, inArray } from 'drizzle-orm';
import { union } from 'drizzle-orm/pg-core';
import type { Transaction } from './database';
import {
  accountAccess,
  accounts,
  balanceForecasts,
  bookingCategories,
  bookings,
  categoryRefusals,
  categorySuggestions,
  goalBookings,
  goalRejections,
  recurringPaymentChoices,
  savingsGoals,
} from './schema';

/** What a user keeps on single bookings of the accounts they own. */
const bookingData = [bookingCategories, goalBookings, goalRejections, categorySuggestions, categoryRefusals] as const;

function bookingIdsOf(tx: Transaction, userId: string) {
  return union(
    tx.select({ id: bookingCategories.bookingId }).from(bookingCategories).where(eq(bookingCategories.userId, userId)),
    tx.select({ id: goalBookings.bookingId }).from(goalBookings).where(eq(goalBookings.userId, userId)),
    tx.select({ id: goalRejections.bookingId }).from(goalRejections).where(eq(goalRejections.userId, userId)),
    tx.select({ id: categorySuggestions.bookingId }).from(categorySuggestions).where(eq(categorySuggestions.userId, userId)),
    tx.select({ id: categoryRefusals.bookingId }).from(categoryRefusals).where(eq(categoryRefusals.userId, userId)),
  );
}

/** Locks the bookings and then the user's rows on them, each in booking order, and deletes the rows; null takes every account. */
async function removeBookingData(tx: Transaction, userId: string, accountId: string | null): Promise<void> {
  const onAccount = accountId === null ? undefined : eq(bookings.accountId, accountId);
  await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(onAccount, inArray(bookings.id, bookingIdsOf(tx, userId))))
    .orderBy(asc(bookings.id))
    .for('key share');
  const accountBookings = tx.select({ id: bookings.id }).from(bookings).where(onAccount);
  for (const table of bookingData) {
    const rows = and(eq(table.userId, userId), accountId === null ? undefined : inArray(table.bookingId, accountBookings));
    await tx.select({ id: table.bookingId }).from(table).where(rows).orderBy(asc(table.bookingId)).for('update');
    await tx.delete(table).where(rows);
  }
}

/**
 * Removes what the user keeps on an account only as its owner: their category assignments, category suggestions and
 * refusals, goal tags and goal rejections on its bookings, the account of their goals on it, their choices on its monthly
 * payments, and the model's forecast of their cash, whatever accounts it covers. Every path that ends an ownership and
 * keeps the account calls it with the account and the user's access row locked.
 */
export async function removeOwnerDataOnAccount(tx: Transaction, userId: string, accountId: string): Promise<void> {
  await tx
    .update(savingsGoals)
    .set({ accountId: null })
    .where(and(eq(savingsGoals.userId, userId), eq(savingsGoals.accountId, accountId)));
  await removeBookingData(tx, userId, accountId);
  await tx
    .delete(recurringPaymentChoices)
    .where(and(eq(recurringPaymentChoices.userId, userId), eq(recurringPaymentChoices.accountId, accountId)));
  await tx.delete(balanceForecasts).where(eq(balanceForecasts.userId, userId));
}

/** Removes the model's forecasts of the owners of accounts that are about to be deleted, with their access rows locked. */
export async function removeForecastsOfOwners(tx: Transaction, accountIds: readonly string[]): Promise<void> {
  const owners = tx
    .select({ id: accountAccess.userId })
    .from(accountAccess)
    .where(and(inArray(accountAccess.accountId, [...accountIds]), eq(accountAccess.role, 'owner')));
  await tx.delete(balanceForecasts).where(inArray(balanceForecasts.userId, owners));
}

/** Removes what a deleted user keeps on single bookings of every account. */
export async function removeAllBookingDataOf(tx: Transaction, userId: string): Promise<void> {
  const bookingAccounts = tx
    .select({ id: bookings.accountId })
    .from(bookings)
    .where(inArray(bookings.id, bookingIdsOf(tx, userId)));
  await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.id, bookingAccounts))
    .orderBy(asc(accounts.id))
    .for('key share');
  await removeBookingData(tx, userId, null);
}

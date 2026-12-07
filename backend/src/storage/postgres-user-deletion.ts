import { and, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { lockUserAssignments } from './postgres-assignment-locks';
import { deleteLoginsWithData } from './postgres-login-deletion';
import { bankLogins, bookingCategories, manualAccountAccess, manualAccounts, users } from './schema';

async function heldLoginIds(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.userId, userId)).orderBy(bankLogins.id);
  return rows.map((row) => row.id);
}

async function deleteOwnedManualAccounts(tx: Transaction, userId: string): Promise<void> {
  const owned = tx
    .select({ id: manualAccountAccess.accountId })
    .from(manualAccountAccess)
    .where(and(eq(manualAccountAccess.userId, userId), eq(manualAccountAccess.role, 'owner')));
  await tx.delete(manualAccounts).where(inArray(manualAccounts.id, owned));
}

export async function deleteUserWithData(tx: Transaction, userId: string): Promise<'done' | 'syncRunning'> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if ((await deleteLoginsWithData(tx, await heldLoginIds(tx, userId))) === 'syncRunning') return 'syncRunning';
  await lockUserAssignments(tx, userId, null);
  await tx.delete(bookingCategories).where(eq(bookingCategories.userId, userId));
  await deleteOwnedManualAccounts(tx, userId);
  await tx.delete(users).where(eq(users.id, userId));
  return 'done';
}

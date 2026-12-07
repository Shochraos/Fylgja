import { and, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { type LockedOwnership, lockAccountOwnership } from './postgres-account-owner-locks';
import { lockUserAssignments } from './postgres-assignment-locks';
import { deleteAccounts, deleteLockedLogins, lockLoginsForDeletion } from './postgres-login-deletion';
import { ownerRows } from './postgres-manual-owner';
import { requireReadCommitted } from './read-committed';
import { accountAccess, bankLogins, bookingCategories, manualAccountAccess, manualAccounts, users } from './schema';
import { tryAccountLock } from './sync-locks';

async function heldLoginIds(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.userId, userId)).orderBy(bankLogins.id);
  return rows.map((row) => row.id);
}

async function ownedAccountIds(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner')))
    .orderBy(accountAccess.accountId);
  return rows.map((row) => row.id);
}

async function soleDetachedAccounts(
  tx: Transaction,
  userId: string,
  owned: readonly string[],
  { accounts: locked, owners }: LockedOwnership,
): Promise<string[] | 'syncRunning'> {
  const ownedIds = new Set(owned);
  const sole: string[] = [];
  for (const { id, loginId } of locked) {
    if (!ownedIds.has(id)) continue;
    const others = (owners.get(id) ?? []).some((owner) => owner !== userId);
    if (loginId !== null || others) continue;
    if ((await tryAccountLock(tx, id)) === 'busy') return 'syncRunning';
    sole.push(id);
  }
  return sole;
}

async function deleteOwnedManualAccounts(tx: Transaction, userId: string): Promise<void> {
  const owned = tx.select({ id: manualAccountAccess.accountId }).from(manualAccountAccess).where(ownerRows(userId));
  await tx.delete(manualAccounts).where(inArray(manualAccounts.id, owned));
}

export async function deleteUserWithData(tx: Transaction, requestedId: string): Promise<'done' | 'syncRunning'> {
  await requireReadCommitted(tx);
  const userId = requestedId.toLowerCase();
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  const logins = await lockLoginsForDeletion(tx, await heldLoginIds(tx, userId));
  if (logins === 'syncRunning') return 'syncRunning';
  const owned = await ownedAccountIds(tx, userId);
  const ownership = await lockAccountOwnership(tx, [...logins.accountIds, ...owned]);
  const sole = await soleDetachedAccounts(tx, userId, owned, ownership);
  if (sole === 'syncRunning') return 'syncRunning';
  await deleteLockedLogins(tx, logins, ownership);
  await deleteAccounts(tx, sole);
  await lockUserAssignments(tx, userId, null);
  await tx.delete(bookingCategories).where(eq(bookingCategories.userId, userId));
  await deleteOwnedManualAccounts(tx, userId);
  await tx.delete(users).where(eq(users.id, userId));
  return 'done';
}

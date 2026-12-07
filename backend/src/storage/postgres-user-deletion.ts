import { and, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { lockAccountOwners, lockAccountRows } from './postgres-account-owner-locks';
import { lockUserAssignments } from './postgres-assignment-locks';
import { deleteAccounts, deleteLoginsWithData } from './postgres-login-deletion';
import { ownerRows } from './postgres-manual-owner';
import { accountAccess, accounts, bankLogins, bookingCategories, manualAccountAccess, manualAccounts, users } from './schema';
import { tryAccountLock } from './sync-locks';

async function heldLoginIds(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.userId, userId)).orderBy(bankLogins.id);
  return rows.map((row) => row.id);
}

async function accountIdsToLock(tx: Transaction, userId: string, loginIds: readonly string[]): Promise<string[]> {
  const onLogins = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.loginId, [...loginIds]));
  const owned = await ownedAccountIds(tx, userId);
  return [...new Set([...onLogins.map((row) => row.id), ...owned])];
}

async function ownedAccountIds(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner')))
    .orderBy(accountAccess.accountId);
  return rows.map((row) => row.id);
}

async function deleteSoleDetachedAccounts(tx: Transaction, userId: string): Promise<'done' | 'syncRunning'> {
  const owned = await ownedAccountIds(tx, userId);
  const locked = await lockAccountRows(tx, owned);
  const owners = await lockAccountOwners(tx, owned);
  const sole: string[] = [];
  for (const { id, loginId } of locked) {
    const others = (owners.get(id) ?? []).some((owner) => owner !== userId);
    if (loginId !== null || others) continue;
    if ((await tryAccountLock(tx, id)) === 'busy') return 'syncRunning';
    sole.push(id);
  }
  await deleteAccounts(tx, sole);
  return 'done';
}

async function deleteOwnedManualAccounts(tx: Transaction, userId: string): Promise<void> {
  const owned = tx.select({ id: manualAccountAccess.accountId }).from(manualAccountAccess).where(ownerRows(userId));
  await tx.delete(manualAccounts).where(inArray(manualAccounts.id, owned));
}

export async function deleteUserWithData(tx: Transaction, userId: string): Promise<'done' | 'syncRunning'> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  const loginIds = await heldLoginIds(tx, userId);
  await lockAccountRows(tx, await accountIdsToLock(tx, userId, loginIds));
  if ((await deleteLoginsWithData(tx, loginIds)) === 'syncRunning') return 'syncRunning';
  if ((await deleteSoleDetachedAccounts(tx, userId)) === 'syncRunning') return 'syncRunning';
  await lockUserAssignments(tx, userId, null);
  await tx.delete(bookingCategories).where(eq(bookingCategories.userId, userId));
  await deleteOwnedManualAccounts(tx, userId);
  await tx.delete(users).where(eq(users.id, userId));
  return 'done';
}

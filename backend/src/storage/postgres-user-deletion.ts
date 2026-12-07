import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Transaction } from './database';
import { lockAccountOwners, lockAccountRows } from './postgres-account-detach';
import { lockUserAssignments } from './postgres-assignment-locks';
import { deleteAccounts, deleteLoginsWithData } from './postgres-login-deletion';
import { ownerRows } from './postgres-manual-owner';
import { accountAccess, accounts, bankLogins, bookingCategories, manualAccountAccess, manualAccounts, users } from './schema';
import { tryAccountLock } from './sync-locks';

async function heldLoginIds(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.userId, userId)).orderBy(bankLogins.id);
  return rows.map((row) => row.id);
}

async function detachedOwnedIds(tx: Transaction, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(accountAccess, eq(accountAccess.accountId, accounts.id))
    .where(and(isNull(accounts.loginId), eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner')))
    .orderBy(accounts.id);
  return rows.map((row) => row.id);
}

async function deleteSoleDetachedAccounts(tx: Transaction, userId: string): Promise<'done' | 'syncRunning'> {
  const candidates = await detachedOwnedIds(tx, userId);
  const present: string[] = [];
  for (const id of candidates) {
    const lock = await tryAccountLock(tx, id);
    if (lock === 'busy') return 'syncRunning';
    if (lock === 'locked') present.push(id);
  }
  const locked = await lockAccountRows(tx, present);
  const owners = await lockAccountOwners(tx, present);
  const sole = locked.filter(({ id, loginId }) => loginId === null && (owners.get(id) ?? []).every((owner) => owner === userId));
  await deleteAccounts(
    tx,
    sole.map((account) => account.id),
  );
  return 'done';
}

async function deleteOwnedManualAccounts(tx: Transaction, userId: string): Promise<void> {
  const owned = tx.select({ id: manualAccountAccess.accountId }).from(manualAccountAccess).where(ownerRows(userId));
  await tx.delete(manualAccounts).where(inArray(manualAccounts.id, owned));
}

export async function deleteUserWithData(tx: Transaction, userId: string): Promise<'done' | 'syncRunning'> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if ((await deleteLoginsWithData(tx, await heldLoginIds(tx, userId))) === 'syncRunning') return 'syncRunning';
  if ((await deleteSoleDetachedAccounts(tx, userId)) === 'syncRunning') return 'syncRunning';
  await lockUserAssignments(tx, userId, null);
  await tx.delete(bookingCategories).where(eq(bookingCategories.userId, userId));
  await deleteOwnedManualAccounts(tx, userId);
  await tx.delete(users).where(eq(users.id, userId));
  return 'done';
}

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { Transaction } from './database';
import { removeUserAssignmentsOnAccount } from './postgres-account-assignments';
import { accountAccess, accounts, syncRuns } from './schema';

export interface LockedAccount {
  readonly id: string;
  readonly loginId: string | null;
}

export async function lockAccountRows(tx: Transaction, accountIds: readonly string[]): Promise<readonly LockedAccount[]> {
  if (accountIds.length === 0) return [];
  return tx
    .select({ id: accounts.id, loginId: accounts.loginId })
    .from(accounts)
    .where(inArray(accounts.id, [...accountIds]))
    .orderBy(asc(accounts.id))
    .for('update');
}

export async function lockAccountOwners(tx: Transaction, accountIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
  const owners = new Map<string, string[]>(accountIds.map((id) => [id, []]));
  if (accountIds.length === 0) return owners;
  const rows = await tx
    .select({ accountId: accountAccess.accountId, userId: accountAccess.userId, role: accountAccess.role })
    .from(accountAccess)
    .where(inArray(accountAccess.accountId, [...accountIds]))
    .orderBy(asc(accountAccess.accountId), asc(accountAccess.userId))
    .for('update');
  for (const row of rows) if (row.role === 'owner') owners.get(row.accountId)?.push(row.userId);
  return owners;
}

export async function removeOwnerAccess(tx: Transaction, userId: string, accountId: string): Promise<void> {
  await removeUserAssignmentsOnAccount(tx, userId, accountId);
  await tx.delete(accountAccess).where(and(eq(accountAccess.accountId, accountId), eq(accountAccess.userId, userId)));
}

export async function detachAccount(tx: Transaction, accountId: string, holderId: string | null): Promise<void> {
  await tx.update(accounts).set({ loginId: null }).where(eq(accounts.id, accountId));
  await tx
    .update(syncRuns)
    .set({ finishedAt: new Date(), result: 'interrupted', reason: 'interruptedRun' })
    .where(and(eq(syncRuns.accountId, accountId), isNull(syncRuns.finishedAt)));
  if (holderId !== null) await removeOwnerAccess(tx, holderId, accountId);
}

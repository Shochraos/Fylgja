import { and, eq, isNull } from 'drizzle-orm';
import type { Transaction } from './database';
import { removeUserAssignmentsOnAccount } from './postgres-account-assignments';
import { accountAccess, accounts, syncRuns } from './schema';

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

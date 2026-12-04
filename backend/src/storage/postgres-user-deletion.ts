import { eq, inArray, type SQL } from 'drizzle-orm';
import type { Transaction } from './postgres-login-rows';
import {
  accountAccess,
  accounts,
  balanceSnapshots,
  bankLogins,
  bookings,
  depotAccess,
  depotHoldings,
  depotStatements,
  depots,
  pendingBookings,
  syncRuns,
  syncState,
  users,
} from './schema';
import { accountLockQuery, loginLockQuery, tryAdvisoryXactLock } from './sync-locks';

async function lockAll(tx: Transaction, ids: readonly string[], query: (id: string) => SQL): Promise<boolean> {
  for (const id of ids) if (!(await tryAdvisoryXactLock(tx, query(id)))) return false;
  return true;
}

async function idsOf(rows: Promise<readonly { readonly id: string }[]>): Promise<string[]> {
  return (await rows).map((row) => row.id);
}

async function deleteDepots(tx: Transaction, depotIds: readonly string[]): Promise<void> {
  if (depotIds.length === 0) return;
  const statementIds = tx.select({ id: depotStatements.id }).from(depotStatements).where(inArray(depotStatements.depotId, depotIds));
  await tx.delete(depotHoldings).where(inArray(depotHoldings.statementId, statementIds));
  await tx.delete(depotStatements).where(inArray(depotStatements.depotId, depotIds));
  await tx.delete(depotAccess).where(inArray(depotAccess.depotId, depotIds));
  await tx.delete(depots).where(inArray(depots.id, depotIds));
}

async function deleteAccounts(tx: Transaction, accountIds: readonly string[]): Promise<void> {
  if (accountIds.length === 0) return;
  await tx.delete(pendingBookings).where(inArray(pendingBookings.accountId, accountIds));
  await tx.delete(balanceSnapshots).where(inArray(balanceSnapshots.accountId, accountIds));
  await tx.delete(bookings).where(inArray(bookings.accountId, accountIds));
  await tx.delete(syncState).where(inArray(syncState.accountId, accountIds));
  await tx.delete(syncRuns).where(inArray(syncRuns.accountId, accountIds));
  await tx.delete(accountAccess).where(inArray(accountAccess.accountId, accountIds));
  await tx.delete(accounts).where(inArray(accounts.id, accountIds));
}

async function heldLoginIds(tx: Transaction, userId: string): Promise<string[]> {
  return idsOf(tx.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.userId, userId)).orderBy(bankLogins.id));
}

async function lockLoginRows(tx: Transaction, loginIds: readonly string[]): Promise<void> {
  if (loginIds.length === 0) return;
  await tx.select({ id: bankLogins.id }).from(bankLogins).where(inArray(bankLogins.id, loginIds)).for('update');
}

async function accountIdsOn(tx: Transaction, loginIds: readonly string[]): Promise<string[]> {
  if (loginIds.length === 0) return [];
  return idsOf(tx.select({ id: accounts.id }).from(accounts).where(inArray(accounts.loginId, loginIds)).orderBy(accounts.id));
}

async function depotIdsOn(tx: Transaction, loginIds: readonly string[]): Promise<string[]> {
  if (loginIds.length === 0) return [];
  return idsOf(tx.select({ id: depots.id }).from(depots).where(inArray(depots.loginId, loginIds)));
}

export async function deleteUserWithData(tx: Transaction, userId: string): Promise<'done' | 'syncRunning'> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  const loginIds = await heldLoginIds(tx, userId);
  if (!(await lockAll(tx, loginIds, loginLockQuery))) return 'syncRunning';
  await lockLoginRows(tx, loginIds);
  const accountIds = await accountIdsOn(tx, loginIds);
  if (!(await lockAll(tx, accountIds, accountLockQuery))) return 'syncRunning';
  await deleteDepots(tx, await depotIdsOn(tx, loginIds));
  await deleteAccounts(tx, accountIds);
  if (loginIds.length > 0) await tx.delete(bankLogins).where(inArray(bankLogins.id, loginIds));
  await tx.delete(users).where(eq(users.id, userId));
  return 'done';
}

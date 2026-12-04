import { eq, inArray, sql } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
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

async function tryLock(tx: Transaction, query: ReturnType<typeof sql>): Promise<boolean> {
  const rows = (await tx.execute(query)) as unknown as readonly { locked: unknown }[];
  requireValid(rows.length === 1, 'stateUnreadable');
  return rows[0]?.locked === true;
}

async function lockLogins(tx: Transaction, loginIds: readonly string[]): Promise<boolean> {
  for (const loginId of loginIds) {
    const query = sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker-login:' || login_key, 0)) as locked
      from bank_logins where id = ${loginId}`;
    if (!(await tryLock(tx, query))) return false;
  }
  return true;
}

async function lockAccounts(tx: Transaction, accountIds: readonly string[]): Promise<boolean> {
  for (const accountId of accountIds) {
    const query = sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker:' || account_key, 0)) as locked
      from accounts where id = ${accountId}`;
    if (!(await tryLock(tx, query))) return false;
  }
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
  const loginIds = await heldLoginIds(tx, userId);
  if (!(await lockLogins(tx, loginIds))) return 'syncRunning';
  await lockLoginRows(tx, loginIds);
  const accountIds = await accountIdsOn(tx, loginIds);
  if (!(await lockAccounts(tx, accountIds))) return 'syncRunning';
  await deleteDepots(tx, await depotIdsOn(tx, loginIds));
  await deleteAccounts(tx, accountIds);
  await tx.delete(bankLogins).where(eq(bankLogins.userId, userId));
  await tx.delete(users).where(eq(users.id, userId));
  return 'done';
}

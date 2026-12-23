import { asc, inArray, type SQL } from 'drizzle-orm';
import type { Transaction } from './database';
import { detachAccount } from './postgres-account-detach';
import { type LockedOwnership, lockAccountOwnership } from './postgres-account-owner-locks';
import { removeForecastsOfOwners } from './postgres-owner-data';
import { requireReadCommitted } from './read-committed';
import {
  accountAccess,
  accounts,
  balanceSnapshots,
  bankLoginListing,
  bankLogins,
  bookings,
  closingBalances,
  depotAccess,
  depotHoldings,
  depotStatements,
  depots,
  pendingBookings,
  syncRuns,
  syncState,
} from './schema';
import { accountLockQuery, tryAdvisoryXactLock, tryLoginLock } from './sync-locks';

async function lockAll(tx: Transaction, ids: readonly string[], query: (id: string) => SQL): Promise<boolean> {
  for (const id of ids) if (!(await tryAdvisoryXactLock(tx, query(id)))) return false;
  return true;
}

async function lockPresentLogins(tx: Transaction, loginIds: readonly string[]): Promise<string[] | 'syncRunning'> {
  const present: string[] = [];
  for (const loginId of loginIds) {
    const lock = await tryLoginLock(tx, loginId);
    if (lock === 'busy') return 'syncRunning';
    if (lock === 'locked') present.push(loginId);
  }
  return present;
}

async function idsOf(rows: Promise<readonly { readonly id: string }[]>): Promise<string[]> {
  return (await rows).map((row) => row.id);
}

export async function deleteDepots(tx: Transaction, depotIds: readonly string[]): Promise<void> {
  if (depotIds.length === 0) return;
  await tx.select({ id: depots.id }).from(depots).where(inArray(depots.id, depotIds)).orderBy(depots.id).for('update');
  const statementIds = tx.select({ id: depotStatements.id }).from(depotStatements).where(inArray(depotStatements.depotId, depotIds));
  await tx.delete(depotHoldings).where(inArray(depotHoldings.statementId, statementIds));
  await tx.delete(depotStatements).where(inArray(depotStatements.depotId, depotIds));
  await tx.delete(depotAccess).where(inArray(depotAccess.depotId, depotIds));
  await tx.delete(depots).where(inArray(depots.id, depotIds));
}

export async function deleteAccounts(tx: Transaction, accountIds: readonly string[]): Promise<void> {
  if (accountIds.length === 0) return;
  await tx.select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, accountIds)).orderBy(accounts.id).for('update');
  await tx.delete(pendingBookings).where(inArray(pendingBookings.accountId, accountIds));
  await tx.delete(balanceSnapshots).where(inArray(balanceSnapshots.accountId, accountIds));
  await tx.delete(bookings).where(inArray(bookings.accountId, accountIds));
  await tx.delete(syncState).where(inArray(syncState.accountId, accountIds));
  await tx.delete(closingBalances).where(inArray(closingBalances.accountId, accountIds));
  await tx.delete(syncRuns).where(inArray(syncRuns.accountId, accountIds));
  await removeForecastsOfOwners(tx, accountIds);
  await tx.delete(accountAccess).where(inArray(accountAccess.accountId, accountIds));
  await tx.delete(accounts).where(inArray(accounts.id, accountIds));
}

async function lockLoginHolders(tx: Transaction, loginIds: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
  const rows = await tx
    .select({ id: bankLogins.id, userId: bankLogins.userId })
    .from(bankLogins)
    .where(inArray(bankLogins.id, loginIds))
    .orderBy(asc(bankLogins.id))
    .for('update');
  return new Map(rows.map((row) => [row.id, row.userId]));
}

function accountIdsOn(tx: Transaction, loginIds: readonly string[]): Promise<string[]> {
  return idsOf(tx.select({ id: accounts.id }).from(accounts).where(inArray(accounts.loginId, loginIds)).orderBy(accounts.id));
}

function depotIdsOn(tx: Transaction, loginIds: readonly string[]): Promise<string[]> {
  return idsOf(tx.select({ id: depots.id }).from(depots).where(inArray(depots.loginId, loginIds)));
}

async function detachJointAccounts(
  tx: Transaction,
  { holders, accountIds }: LockedLogins,
  { accounts: locked, owners }: LockedOwnership,
): Promise<string[]> {
  const onLogins = new Set(accountIds);
  const deleted: string[] = [];
  for (const { id, loginId } of locked) {
    if (!onLogins.has(id)) continue;
    const holder = loginId === null ? null : (holders.get(loginId) ?? null);
    if ((owners.get(id) ?? []).some((owner) => owner !== holder)) await detachAccount(tx, id, holder);
    else deleted.push(id);
  }
  return deleted;
}

export interface LockedLogins {
  readonly loginIds: readonly string[];
  readonly holders: ReadonlyMap<string, string | null>;
  readonly accountIds: readonly string[];
}

export async function lockLoginsForDeletion(tx: Transaction, requested: readonly string[]): Promise<LockedLogins | 'syncRunning'> {
  await requireReadCommitted(tx);
  const loginIds = await lockPresentLogins(tx, requested);
  if (loginIds === 'syncRunning') return 'syncRunning';
  if (loginIds.length === 0) return { loginIds, holders: new Map(), accountIds: [] };
  const holders = await lockLoginHolders(tx, loginIds);
  const accountIds = await accountIdsOn(tx, loginIds);
  if (!(await lockAll(tx, accountIds, accountLockQuery))) return 'syncRunning';
  return { loginIds, holders, accountIds };
}

export async function deleteLockedLogins(tx: Transaction, logins: LockedLogins, ownership: LockedOwnership): Promise<void> {
  if (logins.loginIds.length === 0) return;
  await deleteDepots(tx, await depotIdsOn(tx, logins.loginIds));
  await deleteAccounts(tx, await detachJointAccounts(tx, logins, ownership));
  await tx.delete(bankLoginListing).where(inArray(bankLoginListing.loginId, [...logins.loginIds]));
  await tx.delete(bankLogins).where(inArray(bankLogins.id, [...logins.loginIds]));
}

export async function deleteLoginsWithData(tx: Transaction, requested: readonly string[]): Promise<'done' | 'syncRunning'> {
  const locked = await lockLoginsForDeletion(tx, requested);
  if (locked === 'syncRunning') return 'syncRunning';
  await deleteLockedLogins(tx, locked, await lockAccountOwnership(tx, locked.accountIds));
  return 'done';
}

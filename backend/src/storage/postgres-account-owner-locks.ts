import { asc, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { accountAccess, accounts } from './schema';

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

export interface LockedOwnership {
  readonly accounts: readonly LockedAccount[];
  readonly owners: ReadonlyMap<string, readonly string[]>;
}

export async function lockAccountOwnership(tx: Transaction, accountIds: readonly string[]): Promise<LockedOwnership> {
  const ids = [...new Set(accountIds)];
  const accounts = await lockAccountRows(tx, ids);
  return { accounts, owners: await lockAccountOwners(tx, ids) };
}

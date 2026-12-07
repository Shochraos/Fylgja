import { and, eq } from 'drizzle-orm';
import type { Transaction } from './database';
import { detachAccount, removeOwnerAccess } from './postgres-account-detach';
import { type LockedAccount, lockAccountOwners, lockAccountRows } from './postgres-account-owner-locks';
import { deleteAccounts } from './postgres-login-deletion';
import { requireReadCommitted } from './read-committed';
import { accountAccess, accounts, bankLogins } from './schema';
import { tryAccountLock, tryLoginLock } from './sync-locks';

export type RemoveResult = 'done' | 'notFound' | 'syncRunning';

type LockedRemoval = { readonly kind: 'locked'; readonly account: LockedAccount } | { readonly kind: Exclude<RemoveResult, 'done'> };

async function ownedLogin(tx: Transaction, userId: string, accountId: string): Promise<{ readonly loginId: string | null } | undefined> {
  const [row] = await tx
    .select({ loginId: accounts.loginId })
    .from(accounts)
    .innerJoin(accountAccess, eq(accountAccess.accountId, accounts.id))
    .where(and(eq(accounts.id, accountId), eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner')));
  return row;
}

async function lockRemoval(tx: Transaction, userId: string, accountId: string): Promise<LockedRemoval> {
  const row = await ownedLogin(tx, userId, accountId);
  if (row === undefined) return { kind: 'notFound' };
  const login = row.loginId === null ? 'none' : await tryLoginLock(tx, row.loginId);
  if (login === 'busy') return { kind: 'syncRunning' };
  const lock = await tryAccountLock(tx, accountId);
  if (lock !== 'locked') return { kind: lock === 'gone' ? 'notFound' : 'syncRunning' };
  const [account] = await lockAccountRows(tx, [accountId]);
  if (account === undefined) return { kind: 'notFound' };
  const loginHeld = login === 'locked' && account.loginId === row.loginId;
  if (account.loginId !== null && !loginHeld) return { kind: 'syncRunning' };
  return { kind: 'locked', account };
}

async function holderOf(tx: Transaction, loginId: string | null): Promise<string | null> {
  if (loginId === null) return null;
  const [login] = await tx.select({ userId: bankLogins.userId }).from(bankLogins).where(eq(bankLogins.id, loginId));
  return login?.userId ?? null;
}

export async function removeAccountFor(tx: Transaction, userId: string, accountId: string): Promise<RemoveResult> {
  await requireReadCommitted(tx);
  const locked = await lockRemoval(tx, userId, accountId);
  if (locked.kind !== 'locked') return locked.kind;
  const owners = (await lockAccountOwners(tx, [accountId])).get(accountId) ?? [];
  if (!owners.includes(userId)) return 'notFound';
  if (owners.length === 1) {
    await deleteAccounts(tx, [accountId]);
    return 'done';
  }
  if ((await holderOf(tx, locked.account.loginId)) === userId) await detachAccount(tx, accountId, userId);
  else await removeOwnerAccess(tx, userId, accountId);
  return 'done';
}

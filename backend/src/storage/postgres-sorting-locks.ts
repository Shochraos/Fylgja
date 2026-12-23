import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { ownerOf } from './postgres-booking-locks';
import { lockUser } from './postgres-goal-locks';
import { accountAccess, accounts, categories } from './schema';

export interface LockedSorting {
  readonly categoryIds: ReadonlySet<string>;
  readonly accountIds: readonly string[];
}

/**
 * Locks what every write to a user's suggestions refers to: the user, all their categories, the accounts they own and their
 * owner rows on them. Returns the categories and those accounts whose owner row it holds, or nothing without the user.
 */
export async function lockSorting(tx: Transaction, userId: string): Promise<LockedSorting | undefined> {
  if (!(await lockUser(tx, userId))) return undefined;
  const ownCategories = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.userId, userId))
    .orderBy(asc(categories.id))
    .for('key share');
  const ownAccounts = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, accounts.id), ownerOf(userId)))
    .orderBy(asc(accounts.id))
    .for('key share', { of: accounts });
  const lockedAccounts = ownAccounts.map(({ id }) => id);
  const ownerRows = await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(and(ownerOf(userId), inArray(accountAccess.accountId, lockedAccounts)))
    .orderBy(asc(accountAccess.accountId))
    .for('share');
  return { categoryIds: new Set(ownCategories.map(({ id }) => id)), accountIds: ownerRows.map(({ id }) => id) };
}

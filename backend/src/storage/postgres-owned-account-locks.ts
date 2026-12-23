import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database';
import { ownerOf } from './postgres-booking-locks';
import { lockUser } from './postgres-goal-locks';
import { accountAccess, accounts } from './schema';

/**
 * Locks what a user's own data on some accounts refers to: the user, those of the accounts they own and their owner rows on
 * them. Returns the accounts whose owner row it holds, or nothing without the user.
 */
export async function lockOwnedAccounts(
  tx: Transaction,
  userId: string,
  accountIds: readonly string[],
): Promise<ReadonlySet<string> | undefined> {
  if (!(await lockUser(tx, userId))) return undefined;
  const ownAccounts = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(accountAccess, and(eq(accountAccess.accountId, accounts.id), ownerOf(userId)))
    .where(inArray(accounts.id, [...accountIds]))
    .orderBy(asc(accounts.id))
    .for('key share', { of: accounts });
  const ownerRows = await tx
    .select({ id: accountAccess.accountId })
    .from(accountAccess)
    .where(
      and(
        ownerOf(userId),
        inArray(
          accountAccess.accountId,
          ownAccounts.map(({ id }) => id),
        ),
      ),
    )
    .orderBy(asc(accountAccess.accountId))
    .for('share');
  return new Set(ownerRows.map(({ id }) => id));
}

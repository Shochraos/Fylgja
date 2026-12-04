import { eq } from 'drizzle-orm';
import type { Database } from './database';
import type { Transaction } from './postgres-login-rows';
import { accountAccess, bankLogins, depotAccess } from './schema';

export interface OwnedItem {
  readonly kind: 'account' | 'depot';
  readonly id: string;
}

export async function grantHolderOwnership(tx: Database | Transaction, item: OwnedItem, loginId: string): Promise<void> {
  const [login] = await tx.select({ userId: bankLogins.userId }).from(bankLogins).where(eq(bankLogins.id, loginId));
  const userId = login?.userId;
  if (userId === undefined || userId === null) return;
  if (item.kind === 'account') {
    await tx.insert(accountAccess).values({ accountId: item.id, userId, role: 'owner' }).onConflictDoNothing();
    return;
  }
  await tx.insert(depotAccess).values({ depotId: item.id, userId, role: 'owner' }).onConflictDoNothing();
}

import { eq } from 'drizzle-orm';
import type { Transaction } from './database';
import { requireReadCommitted } from './read-committed';
import { users } from './schema';

export async function lockManualOwner(tx: Transaction, userId: string): Promise<boolean> {
  await requireReadCommitted(tx);
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
  return user !== undefined;
}

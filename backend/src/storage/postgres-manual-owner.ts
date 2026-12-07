import { and, eq } from 'drizzle-orm';
import type { AccessRole } from '../access/item-access';
import type { Transaction } from './database';
import { requireReadCommitted } from './read-committed';
import { manualAccountAccess, manualAccounts, manualBanks, users } from './schema';

export async function lockManualOwner(tx: Transaction, userId: string): Promise<boolean> {
  await requireReadCommitted(tx);
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
  return user !== undefined;
}

export function ownerRows(userId: string) {
  return and(eq(manualAccountAccess.userId, userId), eq(manualAccountAccess.role, 'owner'));
}

export function ownerAccess(userId: string) {
  return and(eq(manualAccountAccess.accountId, manualAccounts.id), ownerRows(userId));
}

export function readableAccess(userId: string) {
  return and(eq(manualAccountAccess.accountId, manualAccounts.id), eq(manualAccountAccess.userId, userId));
}

export function ownBankId({ role, bankId }: { readonly role: AccessRole; readonly bankId: string | null }): string | null {
  return role === 'owner' ? bankId : null;
}

export function ownedBank(userId: string, bankId: string) {
  return and(eq(manualBanks.id, bankId), eq(manualBanks.userId, userId));
}

export async function lockOwnedBank(
  tx: Transaction,
  userId: string,
  bankId: string,
  strength: 'key share' | 'no key update',
): Promise<boolean> {
  const [row] = await tx.select({ id: manualBanks.id }).from(manualBanks).where(ownedBank(userId, bankId)).for(strength);
  return row !== undefined;
}

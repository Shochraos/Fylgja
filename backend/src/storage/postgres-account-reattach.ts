import { and, eq } from 'drizzle-orm';
import type { Transaction } from './database';
import { accountAccess, accounts } from './schema';
import { tryAccountLock } from './sync-locks';

export interface OwnedCopy {
  readonly id: string;
  readonly loginId: string | null;
  readonly bankCode: string;
  readonly createdAt: Date;
}

export type CopyDecision = { readonly kind: 'reattach'; readonly id: string } | { readonly kind: 'alreadyTracked' | 'insert' };

export type OwnedCopyResult = CopyDecision | { readonly kind: 'syncRunning' };

const maxLockAttempts = 2;

function older(a: OwnedCopy, b: OwnedCopy): boolean {
  const byTime = a.createdAt.getTime() - b.createdAt.getTime();
  return byTime < 0 || (byTime === 0 && a.id < b.id);
}

export function decideCopy(copies: readonly OwnedCopy[], bankCode: string): CopyDecision {
  if (copies.some((copy) => copy.loginId !== null)) return { kind: 'alreadyTracked' };
  const oldest = copies
    .filter((copy) => copy.bankCode === bankCode)
    .reduce<OwnedCopy | undefined>((best, copy) => (best === undefined || older(copy, best) ? copy : best), undefined);
  return oldest === undefined ? { kind: 'insert' } : { kind: 'reattach', id: oldest.id };
}

export async function ownedCopies(tx: Transaction, userId: string, iban: string): Promise<readonly OwnedCopy[]> {
  const rows = await tx
    .select({ id: accounts.id, loginId: accounts.loginId, bankCode: accounts.bankCode, createdAt: accounts.createdAt })
    .from(accounts)
    .innerJoin(accountAccess, eq(accountAccess.accountId, accounts.id))
    .where(and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner'), eq(accounts.iban, iban)));
  return rows.map((row) => ({ ...row, id: row.id.toLowerCase() }));
}

async function lockCopy(tx: Transaction, accountId: string): Promise<'locked' | 'busy' | 'gone'> {
  const lock = await tryAccountLock(tx, accountId);
  if (lock !== 'locked') return lock;
  const rows = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for('no key update');
  return rows.length === 1 ? 'locked' : 'gone';
}

export async function lockOwnedCopy(tx: Transaction, userId: string, iban: string, bankCode: string): Promise<OwnedCopyResult> {
  let decision = decideCopy(await ownedCopies(tx, userId, iban), bankCode);
  let lockedId: string | undefined;
  for (let attempt = 0; attempt < maxLockAttempts && decision.kind === 'reattach'; attempt += 1) {
    if (lockedId !== undefined && decision.id < lockedId) return { kind: 'syncRunning' };
    const lock = await lockCopy(tx, decision.id);
    if (lock === 'busy') return { kind: 'syncRunning' };
    if (lock === 'locked') lockedId = decision.id;
    const checked = decideCopy(await ownedCopies(tx, userId, iban), bankCode);
    if (lock === 'locked' && checked.kind === 'reattach' && checked.id === decision.id) return decision;
    decision = checked;
  }
  return decision.kind === 'reattach' ? { kind: 'syncRunning' } : decision;
}

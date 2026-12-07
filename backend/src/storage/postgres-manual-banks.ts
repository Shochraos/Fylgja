import { and, count, eq } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import { manualLimits } from '../manual-accounts/manual-limits';
import type { Database, Transaction } from './database';
import { lockManualOwner } from './postgres-manual-owner';
import { manualBanks } from './schema';
import { isUuid } from './uuid-text';

export type CreateManualBankResult = { readonly id: string } | { readonly reason: 'manualLimitReached' };

const readCommitted = { isolationLevel: 'read committed' } as const;

async function bankCount(tx: Transaction, userId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(manualBanks).where(eq(manualBanks.userId, userId));
  return row?.n ?? 0;
}

function ownedBank(userId: string, bankId: string) {
  return and(eq(manualBanks.id, bankId), eq(manualBanks.userId, userId));
}

export class PostgresManualBanks {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async create(userId: string, name: string, at: Date): Promise<CreateManualBankResult> {
    requireValid(isUuid(userId), 'stateWriteFailed');
    return this.#db.transaction(async (tx) => {
      requireValid(await lockManualOwner(tx, userId), 'stateWriteFailed');
      if ((await bankCount(tx, userId)) >= manualLimits.banksPerUser) return { reason: 'manualLimitReached' } as const;
      const [row] = await tx.insert(manualBanks).values({ userId, name, createdAt: at }).returning({ id: manualBanks.id });
      requireValid(row !== undefined, 'stateWriteFailed');
      return { id: row.id };
    }, readCommitted);
  }

  async rename(userId: string, bankId: string, name: string): Promise<'done' | 'notFound'> {
    if (!isUuid(userId) || !isUuid(bankId)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      if (!(await lockManualOwner(tx, userId))) return 'notFound';
      const rows = await tx.update(manualBanks).set({ name }).where(ownedBank(userId, bankId)).returning({ id: manualBanks.id });
      return rows.length === 0 ? 'notFound' : 'done';
    }, readCommitted);
  }

  async remove(userId: string, bankId: string): Promise<'done' | 'notFound'> {
    if (!isUuid(userId) || !isUuid(bankId)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      if (!(await lockManualOwner(tx, userId))) return 'notFound';
      const rows = await tx.delete(manualBanks).where(ownedBank(userId, bankId)).returning({ id: manualBanks.id });
      return rows.length === 0 ? 'notFound' : 'done';
    }, readCommitted);
  }
}

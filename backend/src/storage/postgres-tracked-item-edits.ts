import { eq } from 'drizzle-orm';
import type { AccountKind } from '../banking/account-kind';
import type { Database } from './database';
import { type RemoveResult, removeAccountFor } from './postgres-account-removal';
import { deleteDepots } from './postgres-login-deletion';
import { requireReadCommitted } from './read-committed';
import { accounts, depots } from './schema';
import { tryLoginLock } from './sync-locks';
import { isUuid } from './uuid-text';

export interface AccountChange {
  readonly displayName?: string;
  readonly kind?: AccountKind;
}

export interface DepotChange {
  readonly displayName?: string;
}

const readCommitted = { isolationLevel: 'read committed' } as const;

async function accountExists(db: Database, accountId: string): Promise<boolean> {
  const rows = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId));
  return rows.length === 1;
}

export class PostgresTrackedItemEdits {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async accountLogin(accountId: string): Promise<string | undefined> {
    if (!isUuid(accountId)) return undefined;
    const [row] = await this.#db.select({ loginId: accounts.loginId }).from(accounts).where(eq(accounts.id, accountId));
    return row?.loginId ?? undefined;
  }

  async depotLogin(depotId: string): Promise<string | undefined> {
    if (!isUuid(depotId)) return undefined;
    const [row] = await this.#db.select({ loginId: depots.loginId }).from(depots).where(eq(depots.id, depotId));
    return row?.loginId;
  }

  async updateAccount(accountId: string, change: AccountChange): Promise<'done' | 'notFound'> {
    if (!isUuid(accountId)) return 'notFound';
    const values = {
      ...(change.displayName === undefined ? {} : { displayName: change.displayName }),
      ...(change.kind === undefined ? {} : { kind: change.kind }),
    };
    if (Object.keys(values).length === 0) return (await accountExists(this.#db, accountId)) ? 'done' : 'notFound';
    const updated = await this.#db.update(accounts).set(values).where(eq(accounts.id, accountId)).returning({ id: accounts.id });
    return updated.length === 1 ? 'done' : 'notFound';
  }

  async updateDepot(depotId: string, change: DepotChange): Promise<'done' | 'notFound'> {
    if (!isUuid(depotId)) return 'notFound';
    if (change.displayName === undefined) return (await this.depotLogin(depotId)) === undefined ? 'notFound' : 'done';
    const updated = await this.#db
      .update(depots)
      .set({ displayName: change.displayName })
      .where(eq(depots.id, depotId))
      .returning({ id: depots.id });
    return updated.length === 1 ? 'done' : 'notFound';
  }

  async removeAccount(userId: string, accountId: string): Promise<RemoveResult> {
    if (!isUuid(userId) || !isUuid(accountId)) return 'notFound';
    return this.#db.transaction((tx) => removeAccountFor(tx, userId.toLowerCase(), accountId.toLowerCase()), readCommitted);
  }

  async removeDepot(depotId: string): Promise<RemoveResult> {
    if (!isUuid(depotId)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const [row] = await tx.select({ loginId: depots.loginId }).from(depots).where(eq(depots.id, depotId));
      if (row === undefined) return 'notFound';
      const lock = await tryLoginLock(tx, row.loginId);
      if (lock === 'gone') return 'notFound';
      if (lock === 'busy') return 'syncRunning';
      await deleteDepots(tx, [depotId]);
      return 'done';
    }, readCommitted);
  }
}

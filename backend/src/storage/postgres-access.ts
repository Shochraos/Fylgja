import { and, eq } from 'drizzle-orm';
import type { AccessRole, AccessStore } from '../access/item-access';
import type { Database } from './database';
import { accountAccess, depotAccess } from './schema';
import { isUuid } from './uuid-text';

export class PostgresAccessStore implements AccessStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async accountRole(userId: string, accountId: string): Promise<AccessRole | undefined> {
    if (!isUuid(userId) || !isUuid(accountId)) return undefined;
    const [row] = await this.#db
      .select({ role: accountAccess.role })
      .from(accountAccess)
      .where(and(eq(accountAccess.userId, userId), eq(accountAccess.accountId, accountId)));
    return row?.role;
  }

  async depotRole(userId: string, depotId: string): Promise<AccessRole | undefined> {
    if (!isUuid(userId) || !isUuid(depotId)) return undefined;
    const [row] = await this.#db
      .select({ role: depotAccess.role })
      .from(depotAccess)
      .where(and(eq(depotAccess.userId, userId), eq(depotAccess.depotId, depotId)));
    return row?.role;
  }
}

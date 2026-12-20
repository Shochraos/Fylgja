import { and, eq } from 'drizzle-orm';
import type { Database } from './database';
import { accountAccess, accounts } from './schema';

export class PostgresReadableAccounts {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async currencies(userId: string): Promise<ReadonlyMap<string, string>> {
    const rows = await this.#db
      .select({ id: accounts.id, currency: accounts.currency })
      .from(accountAccess)
      .innerJoin(accounts, eq(accounts.id, accountAccess.accountId))
      .where(eq(accountAccess.userId, userId.toLowerCase()));
    return new Map(rows.map((row) => [row.id, row.currency]));
  }

  /** The bank accounts the user owns, not those shared with them to view. */
  async owned(userId: string): Promise<ReadonlySet<string>> {
    const rows = await this.#db
      .select({ id: accountAccess.accountId })
      .from(accountAccess)
      .where(and(eq(accountAccess.userId, userId.toLowerCase()), eq(accountAccess.role, 'owner')));
    return new Set(rows.map((row) => row.id));
  }
}

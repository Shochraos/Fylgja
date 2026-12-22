import { eq } from 'drizzle-orm';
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
}

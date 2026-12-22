import { and, eq, isNull } from 'drizzle-orm';
import type { LayoutItems } from '../preferences/card-layout';
import type { Database } from './database';
import { accountAccess, categories, depotAccess } from './schema';

function idsOf(rows: readonly { readonly id: string }[]): ReadonlySet<string> {
  return new Set(rows.map((row) => row.id));
}

export class PostgresLayoutItems {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /**
   * What the dashboard's cards may show the user: the bank accounts they own, not those shared with them to view, every
   * depot they can read, and their own categories without the built-in Transfer, which never counts as spending.
   */
  async of(userId: string): Promise<LayoutItems> {
    const user = userId.toLowerCase();
    const [account, depot, category] = await Promise.all([
      this.#db
        .select({ id: accountAccess.accountId })
        .from(accountAccess)
        .where(and(eq(accountAccess.userId, user), eq(accountAccess.role, 'owner'))),
      this.#db.select({ id: depotAccess.depotId }).from(depotAccess).where(eq(depotAccess.userId, user)),
      this.#db
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.userId, user), isNull(categories.builtIn))),
    ]);
    return { account: idsOf(account), depot: idsOf(depot), category: idsOf(category) };
  }
}

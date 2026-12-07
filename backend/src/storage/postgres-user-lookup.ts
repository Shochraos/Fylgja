import { and, eq, isNull } from 'drizzle-orm';
import type { Database, Transaction } from './database';
import { users } from './schema';

export interface SharePerson {
  readonly username: string;
  readonly displayName: string;
}

export type EnabledUser = SharePerson & { readonly id: string };

export async function enabledUserByUsername(executor: Database | Transaction, username: string): Promise<EnabledUser | undefined> {
  const [row] = await executor
    .select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(users)
    .where(and(eq(users.username, username.toLowerCase()), isNull(users.disabledAt)));
  return row;
}

export class PostgresUserLookup {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  enabledByUsername(username: string): Promise<EnabledUser | undefined> {
    return enabledUserByUsername(this.#db, username);
  }
}

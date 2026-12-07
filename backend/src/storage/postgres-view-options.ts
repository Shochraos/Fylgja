import { and, eq } from 'drizzle-orm';
import type { ViewPage } from '../preferences/view-options';
import type { Database } from './database';
import { hasPostgresError } from './postgres-errors';
import { requireReadCommitted } from './read-committed';
import { userViewOptions } from './schema';

const readCommitted = { isolationLevel: 'read committed' } as const;
const missingUser = { sqlState: '23503', constraint: 'user_view_options_user_id_users_id_fk' } as const;

function rowOf(userId: string, page: ViewPage) {
  return and(eq(userViewOptions.userId, userId.toLowerCase()), eq(userViewOptions.page, page));
}

export class PostgresViewOptions {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async read(userId: string, page: ViewPage): Promise<unknown | undefined> {
    const [row] = await this.#db.select({ options: userViewOptions.options }).from(userViewOptions).where(rowOf(userId, page));
    return row?.options;
  }

  async replace(userId: string, page: ViewPage, options: unknown, now: Date): Promise<'saved' | 'userMissing'> {
    try {
      return await this.#db.transaction(async (tx) => {
        await requireReadCommitted(tx);
        await tx
          .insert(userViewOptions)
          .values({ userId: userId.toLowerCase(), page, options, updatedAt: now })
          .onConflictDoUpdate({ target: [userViewOptions.userId, userViewOptions.page], set: { options, updatedAt: now } });
        return 'saved' as const;
      }, readCommitted);
    } catch (error) {
      if (hasPostgresError(error, missingUser)) return 'userMissing';
      throw error;
    }
  }

  reset(userId: string, page: ViewPage): Promise<void> {
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      await tx.delete(userViewOptions).where(rowOf(userId, page));
    }, readCommitted);
  }
}

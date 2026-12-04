import { and, eq, lt, ne } from 'drizzle-orm';
import type { SessionRecord, SessionStore } from '../auth/auth-store';
import { sessionExpiry } from '../auth/session-lifetime';
import { requireValid } from '../banking/fints/checks';
import type { Database } from './database';
import { sessions } from './schema';
import { isUuid } from './uuid-text';

const sessionColumns = {
  id: sessions.id,
  userId: sessions.userId,
  createdAt: sessions.createdAt,
  lastSeenAt: sessions.lastSeenAt,
};

export class PostgresSessionStore implements SessionStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async create(userId: string, tokenHash: Uint8Array, now: Date): Promise<SessionRecord> {
    const expiresAt = sessionExpiry({ createdAt: now, lastSeenAt: now });
    const [row] = await this.#db
      .insert(sessions)
      .values({ tokenHash, userId, createdAt: now, lastSeenAt: now, expiresAt })
      .returning(sessionColumns);
    requireValid(row, 'stateWriteFailed');
    return row;
  }

  async findByHash(tokenHash: Uint8Array): Promise<SessionRecord | undefined> {
    const [row] = await this.#db.select(sessionColumns).from(sessions).where(eq(sessions.tokenHash, tokenHash));
    return row;
  }

  async touch(id: string, now: Date): Promise<void> {
    if (!isUuid(id)) return;
    const [row] = await this.#db.select({ createdAt: sessions.createdAt }).from(sessions).where(eq(sessions.id, id));
    if (row === undefined) return;
    const expiresAt = sessionExpiry({ createdAt: row.createdAt, lastSeenAt: now });
    await this.#db.update(sessions).set({ lastSeenAt: now, expiresAt }).where(eq(sessions.id, id));
  }

  async remove(id: string): Promise<void> {
    if (!isUuid(id)) return;
    await this.#db.delete(sessions).where(eq(sessions.id, id));
  }

  async removeAllForUser(userId: string, exceptSessionId?: string): Promise<void> {
    if (!isUuid(userId) || (exceptSessionId !== undefined && !isUuid(exceptSessionId))) return;
    const kept = exceptSessionId === undefined ? undefined : ne(sessions.id, exceptSessionId);
    await this.#db.delete(sessions).where(and(eq(sessions.userId, userId), kept));
  }

  async removeExpired(now: Date): Promise<void> {
    await this.#db.delete(sessions).where(lt(sessions.expiresAt, now));
  }
}

import { and, eq, isNull, lt, ne } from 'drizzle-orm';
import type { SessionRecord, SessionStore } from '../auth/auth-store';
import { sessionExpiry } from '../auth/session-lifetime';
import { requireValid } from '../banking/fints/checks';
import type { Database, Transaction } from './database';
import { requireReadCommitted } from './read-committed';
import { sessions, users } from './schema';
import { isUuid } from './uuid-text';

const readCommitted = { isolationLevel: 'read committed' } as const;

const sessionColumns = {
  id: sessions.id,
  userId: sessions.userId,
  createdAt: sessions.createdAt,
  lastSeenAt: sessions.lastSeenAt,
};

async function lockSignedInUser(tx: Transaction, userId: string, verifiedPasswordHash: string | undefined): Promise<boolean> {
  const stillVerified = verifiedPasswordHash === undefined ? undefined : eq(users.passwordHash, verifiedPasswordHash);
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.disabledAt), stillVerified))
    .for('share');
  return rows.length === 1;
}

export class PostgresSessionStore implements SessionStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async create(userId: string, tokenHash: Uint8Array, now: Date, verifiedPasswordHash?: string): Promise<SessionRecord | undefined> {
    if (!isUuid(userId)) return undefined;
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      if (!(await lockSignedInUser(tx, userId, verifiedPasswordHash))) return undefined;
      const expiresAt = sessionExpiry({ createdAt: now, lastSeenAt: now });
      const [row] = await tx
        .insert(sessions)
        .values({ tokenHash, userId, createdAt: now, lastSeenAt: now, expiresAt })
        .returning(sessionColumns);
      requireValid(row, 'stateWriteFailed');
      return row;
    }, readCommitted);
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
    if (!isUuid(userId)) return;
    const kept = exceptSessionId !== undefined && isUuid(exceptSessionId) ? ne(sessions.id, exceptSessionId) : undefined;
    await this.#db.delete(sessions).where(and(eq(sessions.userId, userId), kept));
  }

  async removeExpired(now: Date): Promise<void> {
    await this.#db.delete(sessions).where(lt(sessions.expiresAt, now));
  }
}

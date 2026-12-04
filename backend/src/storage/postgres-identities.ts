import { and, eq, TransactionRollbackError } from 'drizzle-orm';
import type { IdentityStore, NewUser, OidcSubject, UserRecord } from '../auth/auth-store';
import type { Database } from './database';
import type { Transaction } from './postgres-login-rows';
import { toRecord, userColumns } from './postgres-users';
import { userIdentities, users } from './schema';
import { isUuid } from './uuid-text';

async function insertIdentity(executor: Database | Transaction, userId: string, identity: OidcSubject, now: Date): Promise<boolean> {
  const rows = await executor
    .insert(userIdentities)
    .values({ userId, issuer: identity.issuer, subject: identity.subject, createdAt: now })
    .onConflictDoNothing({ target: [userIdentities.issuer, userIdentities.subject] })
    .returning({ id: userIdentities.id });
  return rows.length === 1;
}

export class PostgresIdentityStore implements IdentityStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async findUser(issuer: string, subject: string): Promise<UserRecord | undefined> {
    const [row] = await this.#db
      .select(userColumns)
      .from(userIdentities)
      .innerJoin(users, eq(users.id, userIdentities.userId))
      .where(and(eq(userIdentities.issuer, issuer), eq(userIdentities.subject, subject)));
    return row === undefined ? undefined : toRecord(row);
  }

  async createUser(input: NewUser, identity: OidcSubject, now: Date): Promise<UserRecord | 'usernameTaken' | 'identityInUse'> {
    try {
      return await this.#db.transaction(async (tx) => {
        const [row] = await tx
          .insert(users)
          .values({ ...input, username: input.username.toLowerCase(), createdAt: now, updatedAt: now })
          .onConflictDoNothing({ target: users.username })
          .returning(userColumns);
        if (row === undefined) return 'usernameTaken';
        if (!(await insertIdentity(tx, row.id, identity, now))) tx.rollback();
        return toRecord(row);
      });
    } catch (error) {
      if (error instanceof TransactionRollbackError) return 'identityInUse';
      throw error;
    }
  }

  async link(userId: string, issuer: string, subject: string, now: Date): Promise<'linked' | 'identityInUse'> {
    if (await insertIdentity(this.#db, userId, { issuer, subject }, now)) return 'linked';
    const owner = await this.findUser(issuer, subject);
    return owner?.id === userId ? 'linked' : 'identityInUse';
  }

  async unlink(userId: string): Promise<'unlinked' | 'lastSignInMethod'> {
    if (!isUuid(userId)) return 'lastSignInMethod';
    return this.#db.transaction(async (tx) => {
      const [row] = await tx.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).for('update');
      if (row === undefined || row.passwordHash === null) return 'lastSignInMethod';
      await tx.delete(userIdentities).where(eq(userIdentities.userId, userId));
      return 'unlinked';
    });
  }
}

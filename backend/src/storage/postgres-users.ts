import { eq } from 'drizzle-orm';
import type { NewUser, UserRecord, UserStore } from '../auth/auth-store';
import type { Database, Transaction } from './database';
import { requireReadCommitted } from './read-committed';
import { users } from './schema';
import { isUuid } from './uuid-text';

const readCommitted = { isolationLevel: 'read committed' } as const;

export const userColumns = {
  id: users.id,
  username: users.username,
  displayName: users.displayName,
  passwordHash: users.passwordHash,
  isAdmin: users.isAdmin,
  disabledAt: users.disabledAt,
  mustChangePassword: users.mustChangePassword,
  createdAt: users.createdAt,
  passwordChangedAt: users.passwordChangedAt,
};

export type UserRow = Omit<UserRecord, 'disabled'> & { readonly disabledAt: Date | null };

export function toRecord({ disabledAt, ...row }: UserRow): UserRecord {
  return { ...row, disabled: disabledAt !== null };
}

export async function insertUser(
  executor: Database | Transaction,
  { username, displayName, passwordHash, isAdmin }: NewUser,
  now: Date,
): Promise<UserRecord | 'usernameTaken'> {
  const [row] = await executor
    .insert(users)
    .values({
      username: username.toLowerCase(),
      displayName,
      passwordHash,
      isAdmin,
      createdAt: now,
      updatedAt: now,
      passwordChangedAt: passwordHash === null ? null : now,
    })
    .onConflictDoNothing({ target: users.username })
    .returning(userColumns);
  return row === undefined ? 'usernameTaken' : toRecord(row);
}

export class PostgresUserStore implements UserStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async findByUsername(username: string): Promise<UserRecord | undefined> {
    const [row] = await this.#db.select(userColumns).from(users).where(eq(users.username, username.toLowerCase()));
    return row === undefined ? undefined : toRecord(row);
  }

  async findById(id: string): Promise<UserRecord | undefined> {
    if (!isUuid(id)) return undefined;
    const [row] = await this.#db.select(userColumns).from(users).where(eq(users.id, id));
    return row === undefined ? undefined : toRecord(row);
  }

  create(input: NewUser, now: Date): Promise<UserRecord | 'usernameTaken'> {
    return insertUser(this.#db, input, now);
  }

  async setPassword(id: string, hash: string, mustChange: boolean, now: Date): Promise<void> {
    if (!isUuid(id)) return;
    await this.#db
      .update(users)
      .set({ passwordHash: hash, mustChangePassword: mustChange, updatedAt: now, passwordChangedAt: now })
      .where(eq(users.id, id));
  }

  async setDisplayName(id: string, displayName: string, now: Date): Promise<UserRecord | undefined> {
    if (!isUuid(id)) return undefined;
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const [row] = await tx
        .update(users)
        .set({ displayName, updatedAt: now })
        .where(eq(users.id, id.toLowerCase()))
        .returning(userColumns);
      return row === undefined ? undefined : toRecord(row);
    }, readCommitted);
  }
}

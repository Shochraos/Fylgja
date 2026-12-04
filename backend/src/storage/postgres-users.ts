import { and, count, eq, isNull } from 'drizzle-orm';
import type { NewUser, UserRecord, UserStore } from '../auth/auth-store';
import type { Database } from './database';
import { users } from './schema';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const userColumns = {
  id: users.id,
  username: users.username,
  displayName: users.displayName,
  passwordHash: users.passwordHash,
  isAdmin: users.isAdmin,
  disabledAt: users.disabledAt,
  mustChangePassword: users.mustChangePassword,
  createdAt: users.createdAt,
};

type UserRow = Omit<UserRecord, 'disabled'> & { readonly disabledAt: Date | null };

function toRecord({ disabledAt, ...row }: UserRow): UserRecord {
  return { ...row, disabled: disabledAt !== null };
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
    if (!uuidPattern.test(id)) return undefined;
    const [row] = await this.#db.select(userColumns).from(users).where(eq(users.id, id));
    return row === undefined ? undefined : toRecord(row);
  }

  async create({ username, displayName, passwordHash, isAdmin }: NewUser, now: Date): Promise<UserRecord | 'usernameTaken'> {
    const [row] = await this.#db
      .insert(users)
      .values({ username: username.toLowerCase(), displayName, passwordHash, isAdmin, createdAt: now, updatedAt: now })
      .onConflictDoNothing({ target: users.username })
      .returning(userColumns);
    return row === undefined ? 'usernameTaken' : toRecord(row);
  }

  async setPassword(id: string, hash: string, mustChange: boolean, now: Date): Promise<void> {
    await this.#db.update(users).set({ passwordHash: hash, mustChangePassword: mustChange, updatedAt: now }).where(eq(users.id, id));
  }

  async countActiveAdmins(): Promise<number> {
    const [row] = await this.#db
      .select({ admins: count() })
      .from(users)
      .where(and(eq(users.isAdmin, true), isNull(users.disabledAt)));
    return row?.admins ?? 0;
  }
}

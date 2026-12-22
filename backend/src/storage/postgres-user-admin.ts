import { asc, eq, exists, isNotNull, or, sql } from 'drizzle-orm';
import type { AdminChange, AdminUserView, UserAdminStore, UserDeletion } from '../auth/auth-store';
import { type AdminState, leavesNoActiveAdmin } from '../auth/user-administration';
import type { Database, Transaction } from './database';
import { deleteUserWithData } from './postgres-user-deletion';
import { requireReadCommitted } from './read-committed';
import { sessions, userIdentities, users } from './schema';
import { isUuid } from './uuid-text';

interface Target extends AdminState {
  readonly disabledAt: Date | null;
}

interface LockedAdmins {
  readonly admins: readonly AdminState[];
  readonly target: Target;
}

const readCommitted = { isolationLevel: 'read committed' } as const;

const stateColumns = { id: users.id, isAdmin: users.isAdmin, disabledAt: users.disabledAt };

function stateOf(row: { readonly id: string; readonly isAdmin: boolean; readonly disabledAt: Date | null }): Target {
  return { id: row.id, isAdmin: row.isAdmin, active: row.disabledAt === null, disabledAt: row.disabledAt };
}

/**
 * Locks every admin and the target in ID order. `no key update` keeps two such changes apart and does not wait for writes
 * that hold a user's row `for key share`, such as a category change; it takes its turn with the goal writes and
 * assignments of these users. Only a deletion needs `update`.
 */
async function lockTarget(tx: Transaction, id: string, strength: 'no key update' | 'update'): Promise<LockedAdmins | undefined> {
  await requireReadCommitted(tx);
  const rows = await tx
    .select(stateColumns)
    .from(users)
    .where(or(eq(users.isAdmin, true), eq(users.id, id)))
    .orderBy(asc(users.id))
    .for(strength);
  const targetId = id.toLowerCase();
  const row = rows.find((candidate) => candidate.id === targetId);
  const admins = rows.filter((candidate) => candidate.isAdmin);
  return row === undefined ? undefined : { admins: admins.map(stateOf), target: stateOf(row) };
}

export class PostgresUserAdminStore implements UserAdminStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async list(): Promise<readonly AdminUserView[]> {
    const identity = this.#db.select({ id: userIdentities.id }).from(userIdentities).where(eq(userIdentities.userId, users.id));
    const rows = await this.#db
      .select({
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        isAdmin: users.isAdmin,
        disabledAt: users.disabledAt,
        hasPassword: sql<boolean>`${isNotNull(users.passwordHash)}`,
        hasIdentity: sql<boolean>`${exists(identity)}`,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(asc(users.createdAt), asc(users.username));
    return rows.map(({ disabledAt, ...row }) => ({ ...row, disabled: disabledAt !== null }));
  }

  setAdmin(id: string, admin: boolean, now: Date): Promise<AdminChange> {
    return this.#change(id, { isAdmin: admin }, async (tx, target) => {
      await tx.update(users).set({ isAdmin: admin, updatedAt: now }).where(eq(users.id, target.id));
    });
  }

  setDisabled(id: string, disabled: boolean, now: Date): Promise<AdminChange> {
    return this.#change(id, { active: !disabled }, async (tx, target) => {
      const disabledAt = disabled ? (target.disabledAt ?? now) : null;
      await tx.update(users).set({ disabledAt, updatedAt: now }).where(eq(users.id, target.id));
      if (disabled) await tx.delete(sessions).where(eq(sessions.userId, target.id));
    });
  }

  async resetPassword(id: string, hash: string, now: Date): Promise<'done' | 'notFound'> {
    if (!isUuid(id)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const rows = await tx
        .update(users)
        .set({ passwordHash: hash, mustChangePassword: true, updatedAt: now, passwordChangedAt: now })
        .where(eq(users.id, id))
        .returning({ id: users.id });
      if (rows.length === 0) return 'notFound';
      await tx.delete(sessions).where(eq(sessions.userId, id));
      return 'done';
    }, readCommitted);
  }

  /**
   * Disables the user in a transaction of its own first, which ends their sessions before the deletion waits for the row.
   * A deletion refused after that leaves the user disabled.
   */
  async deleteUser(id: string, now: Date): Promise<UserDeletion> {
    const disabled = await this.setDisabled(id, true, now);
    if (disabled !== 'done') return disabled;
    return this.#db.transaction(async (tx) => {
      const locked = await lockTarget(tx, id, 'update');
      if (locked === undefined) return 'notFound';
      if (leavesNoActiveAdmin(locked.admins, locked.target, null)) return 'lastAdmin';
      return deleteUserWithData(tx, locked.target.id);
    }, readCommitted);
  }

  async #change(id: string, change: Partial<AdminState>, write: (tx: Transaction, target: Target) => Promise<void>): Promise<AdminChange> {
    if (!isUuid(id)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      const locked = await lockTarget(tx, id, 'no key update');
      if (locked === undefined) return 'notFound';
      if (leavesNoActiveAdmin(locked.admins, locked.target, { ...locked.target, ...change })) return 'lastAdmin';
      await write(tx, locked.target);
      return 'done';
    }, readCommitted);
  }
}

import { eq, sql } from 'drizzle-orm';
import type { FirstAdmin, SetupStore, UserRecord } from '../auth/auth-store';
import { requireValid } from '../banking/fints/checks';
import type { Database } from './database';
import type { Transaction } from './postgres-login-rows';
import { appSettings, users } from './schema';

const settingsId = 1;

async function lockSettings(tx: Transaction): Promise<void> {
  const [row] = await tx.select({ id: appSettings.id }).from(appSettings).where(eq(appSettings.id, settingsId)).for('update');
  requireValid(row, 'stateUnreadable');
}

async function anyUserExists(tx: Transaction): Promise<boolean> {
  return (await tx.select({ id: users.id }).from(users).limit(1)).length > 0;
}

async function insertAdmin(tx: Transaction, { username, displayName, passwordHash }: FirstAdmin, now: Date): Promise<UserRecord> {
  const [row] = await tx
    .insert(users)
    .values({ username, displayName, passwordHash, isAdmin: true, createdAt: now, updatedAt: now })
    .returning({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      passwordHash: users.passwordHash,
      isAdmin: users.isAdmin,
      disabledAt: users.disabledAt,
      mustChangePassword: users.mustChangePassword,
      createdAt: users.createdAt,
    });
  requireValid(row, 'stateWriteFailed');
  const { disabledAt, ...record } = row;
  return { ...record, disabled: disabledAt !== null };
}

async function adoptUnownedData(tx: Transaction, adminId: string): Promise<void> {
  await tx.execute(sql`
    insert into account_access (account_id, user_id, role)
    select a.id, ${adminId}, 'owner' from accounts a
    where not exists (select 1 from account_access x where x.account_id = a.id)`);
  await tx.execute(sql`
    insert into depot_access (depot_id, user_id, role)
    select d.id, ${adminId}, 'owner' from depots d
    where not exists (select 1 from depot_access x where x.depot_id = d.id)`);
  await tx.execute(sql`update bank_logins set user_id = ${adminId} where user_id is null`);
}

export class PostgresSetupStore implements SetupStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  createFirstAdmin(input: FirstAdmin, now: Date): Promise<UserRecord | 'setupClosed'> {
    return this.#db.transaction(async (tx) => {
      await lockSettings(tx);
      if (await anyUserExists(tx)) return 'setupClosed';
      const admin = await insertAdmin(tx, input, now);
      await adoptUnownedData(tx, admin.id);
      return admin;
    });
  }
}

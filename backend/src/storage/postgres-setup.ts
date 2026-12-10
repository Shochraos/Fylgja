import { sql } from 'drizzle-orm';
import type { FirstAdmin, SetupStore, UserRecord } from '../auth/auth-store';
import { requireValid } from '../banking/fints/checks';
import type { Database, Transaction } from './database';
import { toRecord, userColumns } from './postgres-users';
import { requireReadCommitted } from './read-committed';
import { users } from './schema';

const readCommitted = { isolationLevel: 'read committed' } as const;

async function lockSetup(tx: Transaction): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('finance-tracker-setup', 0))`);
}

async function anyUserExists(executor: Database | Transaction): Promise<boolean> {
  return (await executor.select({ id: users.id }).from(users).limit(1)).length > 0;
}

async function insertAdmin(tx: Transaction, { username, displayName, passwordHash }: FirstAdmin, now: Date): Promise<UserRecord> {
  const [row] = await tx
    .insert(users)
    .values({ username, displayName, passwordHash, isAdmin: true, createdAt: now, updatedAt: now, passwordChangedAt: now })
    .returning(userColumns);
  requireValid(row, 'stateWriteFailed');
  return toRecord(row);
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

  async isNeeded(): Promise<boolean> {
    return !(await anyUserExists(this.#db));
  }

  createFirstAdmin(input: FirstAdmin, now: Date): Promise<UserRecord | 'setupClosed'> {
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      await lockSetup(tx);
      if (await anyUserExists(tx)) return 'setupClosed';
      const admin = await insertAdmin(tx, input, now);
      await adoptUnownedData(tx, admin.id);
      return admin;
    }, readCommitted);
  }
}

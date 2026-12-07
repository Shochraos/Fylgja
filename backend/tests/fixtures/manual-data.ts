import type { SQL } from 'bun';
import { ValidationError } from '../../src/banking/fints/checks';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { insertUser } from '../../src/storage/postgres-users';
import { withClient } from './postgres-store';
import { withTestDatabase } from './test-database';

export const missing = '00000000-0000-4000-8000-000000000000';

export interface ManualFixture {
  readonly database: DatabaseSettings;
  readonly db: Database;
  readonly sql: SQL;
  readonly alice: string;
  readonly bob: string;
}

export function at(second: number): Date {
  return new Date(Date.UTC(2026, 11, 1, 10, 0, second));
}

async function seededUser(db: Database, username: string): Promise<string> {
  const user = await insertUser(db, { username, displayName: username, passwordHash: null, isAdmin: false }, at(0));
  if (user === 'usernameTaken') throw new Error('taken');
  return user.id;
}

export async function withManualData(run: (fixture: ManualFixture) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => {
        const alice = await seededUser(db, 'alice');
        const bob = await seededUser(db, 'bob');
        await run({ database, db, sql, alice, bob });
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

async function waitingForLocks(sql: SQL, expected: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [row]: { n: number }[] = await sql`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= expected) return;
    await Bun.sleep(25);
  }
  throw new Error('no operation waited for a lock');
}

export async function raceWhileUserHeld<R>(
  { database, db, sql }: ManualFixture,
  userId: string,
  left: (db: Database) => Promise<R>,
  right: (db: Database) => Promise<R>,
): Promise<R[]> {
  const other = openDatabase(database);
  const holder = await sql.reserve();
  try {
    await holder`begin`;
    await holder`select id from users where id = ${userId} for update`;
    const racing = Promise.all([left(db), right(other)]);
    await waitingForLocks(sql, 2);
    await holder`commit`;
    return await racing;
  } finally {
    holder.release();
    await closeDatabase(other);
  }
}

export async function refusalUnderRepeatableRead(db: Database, write: (inner: Database) => Promise<unknown>): Promise<string> {
  try {
    await db.transaction((tx) => write(tx as unknown as Database), { isolationLevel: 'repeatable read' });
  } catch (error) {
    return error instanceof ValidationError ? error.reason : 'unexpected';
  }
  return 'accepted';
}

export async function rowCount(sql: SQL, table: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from ${sql(table)}`;
  return row?.n ?? -1;
}

export async function seedEntries(sql: SQL, accountId: string, count: number): Promise<void> {
  await sql`
    insert into manual_entries (account_id, day, amount_minor, entered_at)
    select ${accountId}, date '2000-01-01' + g, 1, now() from generate_series(0, ${count - 1}) as g`;
}

import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';

export interface RaceDatabase {
  readonly database: DatabaseSettings;
  readonly db: Database;
  readonly sql: SQL;
}

export async function waitingForLocks(sql: SQL, expected: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [row]: { n: number }[] = await sql`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= expected) return;
    await Bun.sleep(25);
  }
  throw new Error('no operation waited for a lock');
}

export async function raceWhileUserHeld<R>(
  { database, db, sql }: RaceDatabase,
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

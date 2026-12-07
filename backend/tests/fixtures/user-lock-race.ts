import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';

const readCommitted = { isolationLevel: 'read committed' } as const;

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

type DeletionOutcome = 'done' | 'syncRunning';

export interface HeldRow {
  readonly table: 'manual_banks' | 'manual_accounts';
  readonly id: string;
}

export async function writeWhileDeletionOpen<R>(
  { database, db, sql }: RaceDatabase,
  userId: string,
  write: (other: Database) => Promise<R>,
): Promise<[DeletionOutcome, PromiseSettledResult<R>]> {
  const other = openDatabase(database);
  const deleted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deletion = db.transaction(async (tx) => {
    const result = await deleteUserWithData(tx, userId);
    deleted.resolve();
    await release.promise;
    return result;
  }, readCommitted);
  let written: Promise<PromiseSettledResult<R>[]> | undefined;
  try {
    await Promise.race([deleted.promise, deletion]);
    written = Promise.allSettled([write(other)]);
    await waitingForLocks(sql, 1);
    release.resolve();
    const [settled] = await written;
    if (settled === undefined) throw new Error('no outcome');
    return [await deletion, settled];
  } finally {
    release.resolve();
    await Promise.allSettled([deletion, written]);
    await closeDatabase(other);
  }
}

export async function deletionWhileWriteOpen<R>(
  { database, db, sql }: RaceDatabase,
  userId: string,
  held: HeldRow,
  write: (other: Database) => Promise<R>,
): Promise<[R, DeletionOutcome]> {
  const other = openDatabase(database);
  const holder = await sql.reserve();
  let open = false;
  let writing: Promise<R> | undefined;
  let deletion: Promise<DeletionOutcome> | undefined;
  try {
    await holder`begin`;
    open = true;
    await holder`select id from ${holder(held.table)} where id = ${held.id} for update`;
    writing = write(other);
    await waitingForLocks(sql, 1);
    deletion = db.transaction((tx) => deleteUserWithData(tx, userId), readCommitted);
    await waitingForLocks(sql, 2);
    await holder`commit`;
    open = false;
    return [await writing, await deletion];
  } finally {
    if (open) await holder`rollback`;
    await Promise.allSettled([writing, deletion]);
    holder.release();
    await closeDatabase(other);
  }
}

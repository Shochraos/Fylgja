import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { accountLockQuery, loginLockQuery, trackingLockQuery, tryAdvisoryXactLock } from '../../src/storage/sync-locks';
import { type HeldData, seedBareUser, seedHeldData, withHeldLock } from '../fixtures/held-data';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';

async function withLocks(run: (db: Database, sql: SQL, held: HeldData) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => run(db, sql, await seedHeldData(sql, await seedBareUser(sql, 'alice'), 'alice-login')));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function freeFromOutside(sql: SQL, key: string): Promise<boolean> {
  const connection = await sql.reserve();
  try {
    const [row]: { locked: boolean }[] = await connection`select pg_try_advisory_lock(hashtextextended(${key}, 0)) as locked`;
    if (row?.locked === true) await connection`select pg_advisory_unlock(hashtextextended(${key}, 0))`;
    return row?.locked === true;
  } finally {
    connection.release();
  }
}

describe.skipIf(!databaseAvailable)('sync locks', () => {
  test('take the login, account and lowercased tracking keys for the transaction only', async () => {
    await withLocks(async (db, sql, held) => {
      const userId = '9b2c1e4a-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
      const keys = [`finance-tracker-login:${held.loginKey}`, `finance-tracker:${held.accountKey}`, `finance-tracker-tracking:${userId}`];
      await db.transaction(async (tx) => {
        expect(await tryAdvisoryXactLock(tx, loginLockQuery(held.loginId))).toBe(true);
        expect(await tryAdvisoryXactLock(tx, accountLockQuery(held.accountId))).toBe(true);
        await tx.execute(trackingLockQuery(userId.toUpperCase()));
        for (const key of keys) expect(await freeFromOutside(sql, key)).toBe(false);
      });
      for (const key of keys) expect(await freeFromOutside(sql, key)).toBe(true);
    });
  });

  test('answer false while another connection holds the key', async () => {
    await withLocks(async (db, sql, held) => {
      await withHeldLock(sql, `finance-tracker-login:${held.loginKey}`, async () => {
        expect(await db.transaction((tx) => tryAdvisoryXactLock(tx, loginLockQuery(held.loginId)))).toBe(false);
        expect(await db.transaction((tx) => tryAdvisoryXactLock(tx, accountLockQuery(held.accountId)))).toBe(true);
      });
      await withHeldLock(sql, `finance-tracker:${held.accountKey}`, async () => {
        expect(await db.transaction((tx) => tryAdvisoryXactLock(tx, accountLockQuery(held.accountId)))).toBe(false);
        expect(await db.transaction((tx) => tryAdvisoryXactLock(tx, loginLockQuery(held.loginId)))).toBe(true);
      });
    });
  });

  test('refuse a missing row', async () => {
    await withLocks(async (db) => {
      const refused = { reason: 'stateUnreadable' };
      await expect(db.transaction((tx) => tryAdvisoryXactLock(tx, loginLockQuery(missing)))).rejects.toMatchObject(refused);
      await expect(db.transaction((tx) => tryAdvisoryXactLock(tx, accountLockQuery(missing)))).rejects.toMatchObject(refused);
    });
  });
});

import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { deleteUserWithData } from '../src/storage/postgres-user-deletion';
import { eachTable, rowCounts, seedBareUser, seedHeldData, withHeldLock } from './fixtures/held-data';
import { withClient } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const perLogin = eachTable(1);

async function withDeletion(run: (db: Database, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (url) => {
    const db = openDatabase(url);
    try {
      await withClient(url, (sql) => run(db, sql));
    } finally {
      await closeDatabase(db);
    }
  });
}

function remove(db: Database, userId: string): Promise<'done' | 'syncRunning'> {
  return db.transaction((tx) => deleteUserWithData(tx, userId));
}

async function userIds(sql: SQL): Promise<string[]> {
  return (await sql`select id from users order by username`).map((row: { id: string }) => row.id);
}

describe.skipIf(!databaseAvailable)('deleteUserWithData', () => {
  test('deletes the user, their login and everything on it and keeps the other user data', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      await seedHeldData(sql, alice, 'alice-login');
      const kept = await seedHeldData(sql, bob, 'bob-login');
      await sql`insert into account_access (account_id, user_id, role) values (${kept.accountId}, ${alice}, 'viewer')`;
      await sql`
        insert into sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
        values (${Buffer.from('alice-token')}, ${alice}, now(), now(), now() + interval '1 day')`;
      expect(await rowCounts(sql)).toEqual(eachTable(2, { account_access: 3 }));
      expect(await remove(db, alice)).toBe('done');
      expect(await rowCounts(sql)).toEqual(perLogin);
      expect(await userIds(sql)).toEqual([bob]);
      expect(await sql`select login_key, user_id from bank_logins`).toEqual([{ login_key: 'bob-login', user_id: bob }]);
      expect(await sql`select account_id, user_id from account_access`).toEqual([{ account_id: kept.accountId, user_id: bob }]);
      expect(await sql`select count(*)::int as n from sessions`).toEqual([{ n: 0 }]);
    });
  });

  test('deletes a user who holds no login', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      expect(await remove(db, alice)).toBe('done');
      expect(await userIds(sql)).toEqual([]);
    });
  });

  test('refuses with syncRunning and deletes nothing while the login lock is held', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      await withHeldLock(sql, `finance-tracker-login:${held.loginKey}`, async () => {
        expect(await remove(db, alice)).toBe('syncRunning');
      });
      expect(await rowCounts(sql)).toEqual(perLogin);
      expect(await userIds(sql)).toEqual([alice]);
    });
  });

  test('refuses with syncRunning and deletes nothing while an account lock is held', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      await withHeldLock(sql, `finance-tracker:${held.accountKey}`, async () => {
        expect(await remove(db, alice)).toBe('syncRunning');
      });
      expect(await rowCounts(sql)).toEqual(perLogin);
      expect(await remove(db, alice)).toBe('done');
    });
  });

  test('deletes despite an interrupted journal when no lock is held', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      await sql`update bank_logins set run_started_at = now() where id = ${held.loginId}`;
      await sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${held.accountId}, now(), '2026-02-01', '2026-02-28')`;
      expect(await remove(db, alice)).toBe('done');
      expect(await rowCounts(sql)).toEqual(eachTable(0));
    });
  });
});

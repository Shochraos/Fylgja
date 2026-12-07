import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { migrateFully, withDatabaseAtMigration } from './fixtures/migration-database';
import { withClient } from './fixtures/postgres-store';
import { databaseAvailable } from './fixtures/test-database';

const sharingMigration = '0011_yielding_supernaut';
const largestPhoto = 2_097_152;
const settingsTables = ['user_preferences', 'user_view_options', 'user_photos'] as const;

async function insertUser(sql: SQL, username: string): Promise<string> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, password_hash, created_at, updated_at)
    values (${username}, ${username}, '$argon2id$x', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z') returning id`;
  if (!user) throw new Error('no user');
  return user.id;
}

async function insertPreferences(sql: SQL, userId: string, theme: string): Promise<void> {
  await sql`
    insert into user_preferences
      (user_id, locale, week_start, theme, colour_scheme, start_page, hide_amounts, compact_tables, updated_at)
    values (${userId}, 'en-DE', 'monday', ${theme}, 'mono', 'dashboard', false, false, now())`;
}

async function insertViewOptions(sql: SQL, userId: string, page: string): Promise<void> {
  await sql`
    insert into user_view_options (user_id, page, options, updated_at)
    values (${userId}, ${page}, ${JSON.stringify({ panelOpen: true })}::jsonb, now())`;
}

async function insertPhoto(sql: SQL, userId: string, contentType: string, size: number): Promise<void> {
  await sql`
    insert into user_photos (user_id, content_type, bytes, updated_at)
    values (${userId}, ${contentType}, ${Buffer.alloc(size, 1)}, now())`;
}

async function rowCount(sql: SQL, table: string, userId: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from ${sql(table)} where user_id = ${userId}`;
  return row?.n ?? -1;
}

async function withSettingsVersion(run: (sql: SQL, existingUserId: string) => Promise<void>): Promise<void> {
  await withDatabaseAtMigration(sharingMigration, async (database) => {
    const existingUserId = await withClient(database, (sql) => insertUser(sql, 'alice'));
    await migrateFully(database);
    await withClient(database, (sql) => run(sql, existingUserId));
  });
}

describe.skipIf(!databaseAvailable)('the settings migration', () => {
  test('leaves password_changed_at null for a user that existed before it', async () => {
    await withSettingsVersion(async (sql, existingUserId) => {
      expect(await sql`select password_changed_at from users where id = ${existingUserId}`).toEqual([{ password_changed_at: null }]);
      expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([{ n: 13 }]);
    });
  });

  test('accepts allowed values and refuses values outside the checks', async () => {
    await withSettingsVersion(async (sql, userId) => {
      await insertPreferences(sql, userId, 'dark');
      await insertViewOptions(sql, userId, 'dashboard');
      await insertViewOptions(sql, userId, 'categories');
      await insertPhoto(sql, userId, 'image/png', largestPhoto);
      const other = await insertUser(sql, 'bob');
      await expect(insertPreferences(sql, other, 'sepia')).rejects.toMatchObject({ errno: '23514' });
      await expect(insertViewOptions(sql, other, 'forecast')).rejects.toMatchObject({ errno: '23514' });
      await expect(insertPhoto(sql, other, 'image/gif', 8)).rejects.toMatchObject({ errno: '23514' });
      await expect(insertPhoto(sql, other, 'image/jpeg', largestPhoto + 1)).rejects.toMatchObject({ errno: '23514' });
      await expect(insertPhoto(sql, other, 'image/jpeg', 0)).rejects.toMatchObject({ errno: '23514' });
    });
  });

  test('deleting a user removes its rows in all three tables and keeps the others', async () => {
    await withSettingsVersion(async (sql, userId) => {
      const other = await insertUser(sql, 'bob');
      for (const id of [userId, other]) {
        await insertPreferences(sql, id, 'light');
        await insertViewOptions(sql, id, 'dashboard');
        await insertPhoto(sql, id, 'image/jpeg', 3);
      }
      await sql`delete from users where id = ${userId}`;
      for (const table of settingsTables) {
        expect(await rowCount(sql, table, userId)).toBe(0);
        expect(await rowCount(sql, table, other)).toBe(1);
      }
    });
  });
});

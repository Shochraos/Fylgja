import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { colourSchemes, locales, startPages, themes, weekStarts } from '../../src/preferences/preference-values';
import { viewPages } from '../../src/preferences/view-pages';
import { migrateFully, withDatabaseAtMigration } from '../fixtures/migration-database';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const sharingMigration = '0011_yielding_supernaut';
const largestPhoto = 2_097_152;
const settingsTables = ['user_preferences', 'user_view_options', 'user_photos'] as const;

type PreferenceColumn = 'locale' | 'week_start' | 'theme' | 'colour_scheme' | 'start_page';

const preferenceColumns: readonly { column: PreferenceColumn; allowed: readonly string[]; refused: string }[] = [
  { column: 'locale', allowed: locales, refused: 'de_DE' },
  { column: 'week_start', allowed: weekStarts, refused: 'saturday' },
  { column: 'theme', allowed: themes, refused: 'sepia' },
  { column: 'colour_scheme', allowed: colourSchemes, refused: 'rose_pine' },
  { column: 'start_page', allowed: startPages, refused: 'forcast' },
];

async function insertUser(sql: SQL, username: string): Promise<string> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, password_hash, created_at, updated_at)
    values (${username}, ${username}, '$argon2id$x', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z') returning id`;
  if (!user) throw new Error('no user');
  return user.id;
}

async function insertPreferences(sql: SQL, userId: string, change: Partial<Record<PreferenceColumn, string>> = {}): Promise<void> {
  const row = { locale: 'en-DE', week_start: 'monday', theme: 'system', colour_scheme: 'mono', start_page: 'dashboard', ...change };
  await sql`
    insert into user_preferences
      (user_id, locale, week_start, theme, colour_scheme, start_page, hide_amounts, compact_tables, updated_at)
    values (${userId}, ${row.locale}, ${row.week_start}, ${row.theme}, ${row.colour_scheme}, ${row.start_page}, false, false, now())`;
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

  test('accepts every allowed preference value and refuses one outside each check', async () => {
    await withSettingsVersion(async (sql, userId) => {
      for (const { column, allowed, refused } of preferenceColumns) {
        for (const value of allowed) {
          await insertPreferences(sql, userId, { [column]: value });
          await sql`delete from user_preferences where user_id = ${userId}`;
        }
        await expect(insertPreferences(sql, userId, { [column]: refused })).rejects.toMatchObject({ errno: '23514' });
      }
    });
  });

  test('accepts every view page and refuses another', async () => {
    await withSettingsVersion(async (sql, userId) => {
      for (const page of viewPages) await insertViewOptions(sql, userId, page);
      expect(await rowCount(sql, 'user_view_options', userId)).toBe(viewPages.length);
      await expect(insertViewOptions(sql, userId, 'forecast')).rejects.toMatchObject({ errno: '23514' });
    });
  });

  test('accepts photos of an allowed type and size and refuses others', async () => {
    await withSettingsVersion(async (sql, userId) => {
      await insertPhoto(sql, userId, 'image/png', largestPhoto);
      const other = await insertUser(sql, 'bob');
      await expect(insertPhoto(sql, other, 'image/gif', 8)).rejects.toMatchObject({ errno: '23514' });
      await expect(insertPhoto(sql, other, 'image/jpeg', largestPhoto + 1)).rejects.toMatchObject({ errno: '23514' });
      await expect(insertPhoto(sql, other, 'image/jpeg', 0)).rejects.toMatchObject({ errno: '23514' });
    });
  });

  test('deleting a user removes its rows in all three tables and keeps the others', async () => {
    await withSettingsVersion(async (sql, userId) => {
      const other = await insertUser(sql, 'bob');
      for (const id of [userId, other]) {
        await insertPreferences(sql, id, { theme: 'light' });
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

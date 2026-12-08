import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { defaultPreferences, type Preferences } from '../../src/preferences/preference-values';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresUserPreferences } from '../../src/storage/postgres-user-preferences';
import { seedBareUser } from '../fixtures/held-data';
import { outcomeOf, raceWhileHeld } from '../fixtures/held-transaction-race';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const now = new Date('2026-12-07T10:00:00.000Z');
const later = new Date('2026-12-07T11:00:00.000Z');
const missingUser = '00000000-0000-4000-8000-000000000000';

async function withPreferences(
  run: (preferences: PostgresUserPreferences, sql: SQL, race: RaceDatabase) => Promise<void>,
  isolation?: 'repeatable read',
): Promise<void> {
  await withTestDatabase(async (database) => {
    await withClient(database, async (sql) => {
      if (isolation !== undefined) await sql.unsafe(`alter database ${database.name} set default_transaction_isolation = '${isolation}'`);
      const db: Database = openDatabase(database);
      try {
        await run(new PostgresUserPreferences(db), sql, { database, db, sql });
      } finally {
        await closeDatabase(db);
      }
    });
  });
}

async function storedRows(sql: SQL): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from user_preferences`;
  return row?.n ?? -1;
}

describe.skipIf(!databaseAvailable)('PostgresUserPreferences', () => {
  test('a read without a row returns the defaults and writes nothing', async () => {
    await withPreferences(async (preferences, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      expect(await preferences.read(userId)).toEqual(defaultPreferences);
      expect(await storedRows(sql)).toBe(0);
    });
  });

  test('a read maps a stored row column by column', async () => {
    await withPreferences(async (preferences, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await sql`
        insert into user_preferences
          (user_id, locale, week_start, theme, colour_scheme, start_page, hide_amounts, compact_tables, updated_at)
        values (${userId}, 'de-DE', 'sunday', 'dark', 'rose-pine', 'forecast', true, true, now())`;
      expect(await preferences.read(userId)).toEqual({
        locale: 'de-DE',
        weekStart: 'sunday',
        theme: 'dark',
        colourScheme: 'rose-pine',
        startPage: 'forecast',
        hideAmounts: true,
        compactTables: true,
      });
    });
  });

  test('a first change stores the defaults with the change and returns the full preferences', async () => {
    await withPreferences(async (preferences, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      const changed = { ...defaultPreferences, theme: 'dark', hideAmounts: true } as const;
      expect(await preferences.change(userId, { theme: 'dark', hideAmounts: true }, now)).toEqual(changed);
      expect(await preferences.read(userId)).toEqual(changed);
      const [row]: { updated_at: Date }[] = await sql`select updated_at from user_preferences where user_id = ${userId}`;
      expect(row?.updated_at).toEqual(now);
    });
  });

  test('a later change sets only the given fields and the same field is last write wins', async () => {
    await withPreferences(async (preferences, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await preferences.change(userId, { theme: 'dark', locale: 'en-GB' }, now);
      expect(await preferences.change(userId, { theme: 'light' }, later)).toEqual({
        ...defaultPreferences,
        theme: 'light',
        locale: 'en-GB',
      });
      const [row]: { updated_at: Date }[] = await sql`select updated_at from user_preferences where user_id = ${userId}`;
      expect(row?.updated_at).toEqual(later);
    });
  });

  test('an uppercase user ID reads and changes the same row', async () => {
    await withPreferences(async (preferences, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await preferences.change(userId.toUpperCase(), { colourScheme: 'nord' }, now);
      expect(await preferences.read(userId)).toEqual({ ...defaultPreferences, colourScheme: 'nord' });
      expect(await preferences.read(userId.toUpperCase())).toEqual({ ...defaultPreferences, colourScheme: 'nord' });
      expect(await storedRows(sql)).toBe(1);
    });
  });

  test('an extra userId key in a change never moves the row and the known field still applies', async () => {
    await withPreferences(async (preferences, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      await preferences.change(alice, { locale: 'en-GB' }, now);
      const smuggled = { theme: 'dark', userId: bob } as unknown as Partial<Preferences>;
      expect(await preferences.change(alice, smuggled, later)).toEqual({ ...defaultPreferences, locale: 'en-GB', theme: 'dark' });
      const rows: { user_id: string; theme: string }[] = await sql`select user_id, theme from user_preferences`;
      expect(rows).toEqual([{ user_id: alice, theme: 'dark' }]);
    });
  });

  test('a first change carrying an extra userId key stores the row under the caller', async () => {
    await withPreferences(async (preferences, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const smuggled = { theme: 'dark', userId: bob } as unknown as Partial<Preferences>;
      await preferences.change(alice, smuggled, now);
      const rows: { user_id: string; theme: string }[] = await sql`select user_id, theme from user_preferences`;
      expect(rows).toEqual([{ user_id: alice, theme: 'dark' }]);
    });
  });

  test('a change for a user deleted before the write is userMissing and stores nothing', async () => {
    await withPreferences(async (preferences, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await sql`delete from users where id = ${userId}`;
      expect(await preferences.change(userId, { theme: 'dark' }, now)).toBe('userMissing');
      expect(await preferences.change(missingUser, { theme: 'dark' }, now)).toBe('userMissing');
      expect(await storedRows(sql)).toBe(0);
    });
  });

  test('a change leaves another user untouched', async () => {
    await withPreferences(async (preferences, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      await preferences.change(alice, { startPage: 'categories' }, now);
      expect(await preferences.read(bob)).toEqual(defaultPreferences);
    });
  });
});

describe.skipIf(!databaseAvailable)('PostgresUserPreferences under a repeatable read default', () => {
  test('two concurrent changes of different fields both survive', async () => {
    await withPreferences(async (preferences, sql, race) => {
      const userId = await seedBareUser(sql, 'alice');
      const [left, right] = await raceWhileHeld(
        race,
        (holder) => holder`
          insert into user_preferences
            (user_id, locale, week_start, theme, colour_scheme, start_page, hide_amounts, compact_tables, updated_at)
          values (${userId}, 'en-DE', 'monday', 'system', 'mono', 'dashboard', false, false, now())`,
        (db) => new PostgresUserPreferences(db).change(userId, { theme: 'dark' }, now),
        (db) => new PostgresUserPreferences(db).change(userId, { locale: 'de-DE' }, later),
      );
      expect(outcomeOf(left)).toMatchObject({ theme: 'dark' });
      expect(outcomeOf(right)).toMatchObject({ locale: 'de-DE' });
      expect(await preferences.read(userId)).toEqual({ ...defaultPreferences, theme: 'dark', locale: 'de-DE' });
    }, 'repeatable read');
  });
});

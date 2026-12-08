import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresViewOptions } from '../../src/storage/postgres-view-options';
import { seedBareUser } from '../fixtures/held-data';
import { oneWhileHeld, outcomeOf } from '../fixtures/held-transaction-race';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const now = new Date('2026-12-07T10:00:00.000Z');
const later = new Date('2026-12-07T11:00:00.000Z');
const missingUser = '00000000-0000-4000-8000-000000000000';

const dashboard = {
  panelOpen: false,
  trendAccounts: ['00000000-0000-4000-8000-000000000001'],
  history: '24m',
  sections: { recentTransactions: false, comingUp: true },
};

async function withViewOptions(
  run: (viewOptions: PostgresViewOptions, sql: SQL, race: RaceDatabase) => Promise<void>,
  isolation?: 'repeatable read',
): Promise<void> {
  await withTestDatabase(async (database) => {
    await withClient(database, async (sql) => {
      if (isolation !== undefined) await sql.unsafe(`alter database ${database.name} set default_transaction_isolation = '${isolation}'`);
      const db = openDatabase(database);
      try {
        await run(new PostgresViewOptions(db), sql, { database, db, sql });
      } finally {
        await closeDatabase(db);
      }
    });
  });
}

describe.skipIf(!databaseAvailable)('PostgresViewOptions', () => {
  test('a read without a row is undefined', async () => {
    await withViewOptions(async (viewOptions, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      expect(await viewOptions.read(userId, 'dashboard')).toBeUndefined();
    });
  });

  test('a replaced object reads back and a second replace overwrites it', async () => {
    await withViewOptions(async (viewOptions, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      expect(await viewOptions.replace(userId, 'dashboard', dashboard, now)).toBe('saved');
      expect(await viewOptions.read(userId, 'dashboard')).toEqual(dashboard);
      expect(await viewOptions.replace(userId, 'dashboard', { panelOpen: true }, later)).toBe('saved');
      expect(await viewOptions.read(userId, 'dashboard')).toEqual({ panelOpen: true });
      const [row]: { updated_at: Date }[] = await sql`select updated_at from user_view_options where user_id = ${userId}`;
      expect(row?.updated_at).toEqual(later);
    });
  });

  test('a replace stores a jsonb object whose fields PostgreSQL can read', async () => {
    await withViewOptions(async (viewOptions, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await viewOptions.replace(userId, 'dashboard', dashboard, now);
      const [row]: { kind: string; history: string | null; panel: string | null }[] = await sql`
        select jsonb_typeof(options) as kind, options->>'history' as history, options->>'panelOpen' as panel
        from user_view_options where user_id = ${userId}`;
      expect(row).toEqual({ kind: 'object', history: '24m', panel: 'false' });
    });
  });

  test('a replace for a missing user is userMissing and stores nothing', async () => {
    await withViewOptions(async (viewOptions, sql) => {
      expect(await viewOptions.replace(missingUser, 'dashboard', dashboard, now)).toBe('userMissing');
      const [row]: { n: number }[] = await sql`select count(*)::int as n from user_view_options`;
      expect(row?.n).toBe(0);
    });
  });

  test('pages and users are kept apart', async () => {
    await withViewOptions(async (viewOptions, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      await viewOptions.replace(alice, 'dashboard', dashboard, now);
      await viewOptions.replace(alice, 'categories', { includePending: true }, now);
      expect(await viewOptions.read(alice, 'categories')).toEqual({ includePending: true });
      expect(await viewOptions.read(bob, 'dashboard')).toBeUndefined();
    });
  });

  test('a reset deletes only that page', async () => {
    await withViewOptions(async (viewOptions, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await viewOptions.replace(userId, 'dashboard', dashboard, now);
      await viewOptions.replace(userId, 'categories', { includePending: true }, now);
      await viewOptions.reset(userId, 'dashboard');
      expect(await viewOptions.read(userId, 'dashboard')).toBeUndefined();
      expect(await viewOptions.read(userId, 'categories')).toEqual({ includePending: true });
      await viewOptions.reset(userId, 'dashboard');
    });
  });

  test('an uppercase user ID replaces, reads and resets the same row', async () => {
    await withViewOptions(async (viewOptions, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await viewOptions.replace(userId.toUpperCase(), 'dashboard', dashboard, now);
      expect(await viewOptions.read(userId, 'dashboard')).toEqual(dashboard);
      expect(await viewOptions.read(userId.toUpperCase(), 'dashboard')).toEqual(dashboard);
      await viewOptions.reset(userId.toUpperCase(), 'dashboard');
      expect(await viewOptions.read(userId, 'dashboard')).toBeUndefined();
    });
  });
});

describe.skipIf(!databaseAvailable)('PostgresViewOptions under a repeatable read default', () => {
  test('a replace waits for a concurrent insert of the row and then overwrites it', async () => {
    await withViewOptions(async (viewOptions, sql, race) => {
      const userId = await seedBareUser(sql, 'alice');
      const result = await oneWhileHeld(
        race,
        (holder) => holder`
          insert into user_view_options (user_id, page, options, updated_at)
          values (${userId}, 'dashboard', ${{ panelOpen: true }}, now())`,
        (db) => new PostgresViewOptions(db).replace(userId, 'dashboard', dashboard, later),
      );
      expect(outcomeOf(result)).toBe('saved');
      expect(await viewOptions.read(userId, 'dashboard')).toEqual(dashboard);
    }, 'repeatable read');
  });
});

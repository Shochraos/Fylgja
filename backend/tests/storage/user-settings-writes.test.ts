import { beforeAll, describe, expect, test } from 'bun:test';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresUserPhotos } from '../../src/storage/postgres-user-photos';
import { PostgresUserPreferences } from '../../src/storage/postgres-user-preferences';
import { PostgresViewOptions } from '../../src/storage/postgres-view-options';
import { seedBareUser } from '../fixtures/held-data';
import { oneWhileHeld, outcomeOf, raceWhileHeld } from '../fixtures/held-transaction-race';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const now = new Date('2026-12-07T10:00:00.000Z');
const later = new Date('2026-12-07T11:00:00.000Z');
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x00, 0xff]);
const jpeg = { contentType: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x00, 0xff]) } as const;
const dashboard = { panelOpen: false, trendAccounts: null, history: '24m', sections: { recentTransactions: false, comingUp: true } };

describe.skipIf(!databaseAvailable)('user setting writes under a repeatable read default', () => {
  const shared = sharedServer();

  beforeAll(async () => {
    const server = shared();
    await server.sql.unsafe(`alter database ${server.app.settings.database.name} set default_transaction_isolation = 'repeatable read'`);
  });

  async function withRace(run: (race: RaceDatabase) => Promise<void>): Promise<void> {
    const server = shared();
    const db: Database = openDatabase(server.app.settings.database);
    try {
      await run({ database: server.app.settings.database, db, sql: server.sql });
    } finally {
      await closeDatabase(db);
    }
  }

  test('a photo upload waits for a concurrent insert of the row and then overwrites it', async () => {
    await withRace(async (race) => {
      const userId = await seedBareUser(race.sql, 'photo-alice');
      const result = await oneWhileHeld(
        race,
        (holder) => holder`
          insert into user_photos (user_id, content_type, bytes, updated_at) values (${userId}, 'image/png', ${Buffer.from(png)}, now())`,
        (db) => new PostgresUserPhotos(db).replace(userId, jpeg, later),
      );
      expect(outcomeOf(result)).toBe('saved');
      const stored = await new PostgresUserPhotos(race.db).read(userId);
      expect(stored?.bytes.constructor).toBe(Uint8Array);
      expect({ contentType: stored?.contentType, bytes: [...(stored?.bytes ?? [])] }).toEqual({
        contentType: 'image/jpeg',
        bytes: [...jpeg.bytes],
      });
    });
  });

  test('a view options replace waits for a concurrent insert of the row and then overwrites it', async () => {
    await withRace(async (race) => {
      const userId = await seedBareUser(race.sql, 'view-alice');
      const result = await oneWhileHeld(
        race,
        (holder) => holder`
          insert into user_view_options (user_id, page, options, updated_at) values (${userId}, 'dashboard', ${{ panelOpen: true }}, now())`,
        (db) => new PostgresViewOptions(db).replace(userId, 'dashboard', dashboard, later),
      );
      expect(outcomeOf(result)).toBe('saved');
      expect(await new PostgresViewOptions(race.db).read(userId, 'dashboard')).toEqual(dashboard);
    });
  });

  test('two concurrent preference changes of different fields both survive', async () => {
    await withRace(async (race) => {
      const userId = await seedBareUser(race.sql, 'preference-alice');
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
      expect(await new PostgresUserPreferences(race.db).read(userId)).toEqual({ ...defaultPreferences, theme: 'dark', locale: 'de-DE' });
    });
  });
});

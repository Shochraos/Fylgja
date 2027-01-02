import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { migrateDatabase } from '../../src/storage/migrate';
import { sqlOptions } from '../../src/storage/sql-options';
import { migrateBefore, withDatabase, withEmptyDatabase } from '../fixtures/earlier-migrations';
import { databaseAvailable } from '../fixtures/test-database';

const firstHueMigration = 19;

/** What each colour slot of 1.0 looks like today: its hue from this migration, as the colour that hue has since become. */
const slotColours = [
  { slot: 1, colour: '#1a99bf' },
  { slot: 2, colour: '#7eb771' },
  { slot: 3, colour: '#d2a651' },
  { slot: 4, colour: '#e58f6e' },
  { slot: 5, colour: '#b977b3' },
  { slot: 6, colour: '#18ada0' },
  { slot: 7, colour: '#dc7f8f' },
  { slot: 8, colour: '#877bc8' },
  { slot: 9, colour: '#3b90c6' },
  { slot: 10, colour: '#b0b257' },
];

async function seedSlotCategories(sql: SQL): Promise<string> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, created_at, updated_at) values ('slots', 'Slots', now(), now()) returning id`;
  if (user === undefined) throw new Error('no user');
  for (const { slot } of slotColours)
    await sql`insert into categories (user_id, name, colour) values (${user.id}, ${`slot ${slot}`}, ${slot})`;
  await sql`insert into categories (user_id, name, colour, built_in) values (${user.id}, 'Transfer', 10, 'transfer')`;
  return user.id;
}

describe.skipIf(!databaseAvailable)('category hue migration', () => {
  test('a category stored under 1.0 keeps its look: each colour slot becomes the colour of its hue, and Transfer that of hue 110', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, (db) => migrateBefore(db, firstHueMigration));
      const sql = new SQL(sqlOptions(database));
      try {
        const userId = await seedSlotCategories(sql);
        await withDatabase(database, migrateDatabase);
        const stored: { name: string; colour: string; built_in: string | null }[] =
          await sql`select name, colour, built_in from categories where user_id = ${userId}`;
        expect([...stored].sort((left, right) => left.name.localeCompare(right.name, 'en', { numeric: true }))).toEqual([
          ...slotColours.map(({ slot, colour }) => ({ name: `slot ${slot}`, colour, built_in: null })),
          { name: 'Transfer', colour: '#b0b257', built_in: 'transfer' },
        ]);
      } finally {
        await sql.close();
      }
    });
  });
});

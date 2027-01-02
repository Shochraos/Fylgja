import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { migrateDatabase } from '../../src/storage/migrate';
import { sqlOptions } from '../../src/storage/sql-options';
import { migrateBefore, withDatabase, withEmptyDatabase } from '../fixtures/earlier-migrations';
import { seedBareUser, seedHeldData } from '../fixtures/held-data';
import { databaseAvailable } from '../fixtures/test-database';

const firstColourMigration = 24;

/**
 * oklch(0.685 + 0.065 * cos(hue - 85deg) 0.115 hue) as sRGB, each channel clamped. Worked out through CIE XYZ with the
 * matrices of CSS Color 4, while the migration goes straight from LMS to sRGB. Hue 200 lies outside sRGB.
 */
const hueColours = [
  { hue: 0, colour: '#d57c99' },
  { hue: 85, colour: '#cfa851' },
  { hue: 110, colour: '#b0b257' },
  { hue: 200, colour: '#00a6ad' },
  { hue: 225, colour: '#1a99bf' },
  { hue: 359, colour: '#d47c9a' },
];

/** Every hue a category can have, as the user's own categories, the built-in Transfer, and a booking sorted into each of two. */
async function seedHues(sql: SQL): Promise<string> {
  const userId = await seedBareUser(sql, 'alice');
  await seedHeldData(sql, userId, 'alice-login');
  await sql`insert into categories (user_id, name, hue) select ${userId}, 'hue ' || hue, hue from generate_series(0, 359) as hue`;
  await sql`insert into categories (user_id, name, hue, built_in) values (${userId}, 'Transfer', 110, 'transfer')`;
  await sql`insert into booking_categories (user_id, booking_id, category_id)
    select ${userId}, bookings.id, categories.id from bookings, categories where categories.name = 'hue 225'`;
  return userId;
}

describe.skipIf(!databaseAvailable)('category colour migration', () => {
  test('every stored hue becomes the colour it has midway between light and dark, categories and their bookings stay, and only #rrggbb in lower case is stored', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, (db) => migrateBefore(db, firstColourMigration));
      const sql = new SQL(sqlOptions(database));
      try {
        const userId = await seedHues(sql);
        const before = await sql`select id, user_id, name, built_in from categories order by id`;
        const sorted = await sql`select * from booking_categories order by booking_id`;
        expect(sorted).not.toEqual([]);
        await withDatabase(database, migrateDatabase);

        expect(await sql`select id, user_id, name, built_in from categories order by id`).toEqual(before);
        expect(await sql`select * from booking_categories order by booking_id`).toEqual(sorted);
        for (const { hue, colour } of hueColours)
          expect(await sql`select name, colour from categories where name = ${`hue ${hue}`}`).toEqual([{ name: `hue ${hue}`, colour }]);
        expect(await sql`select colour from categories where built_in = 'transfer'`).toEqual([{ colour: '#b0b257' }]);

        expect(
          await sql`select column_name, data_type, is_nullable from information_schema.columns
            where table_schema = 'public' and table_name = 'categories' and column_name in ('colour', 'hue')`,
        ).toEqual([{ column_name: 'colour', data_type: 'text', is_nullable: 'NO' }]);
        expect(
          await sql`select conname from pg_constraint where conrelid = 'categories'::regclass and contype = 'c' order by conname`,
        ).toEqual([{ conname: 'categories_built_in_check' }, { conname: 'categories_colour_check' }]);
        for (const colour of ['#1A99BF', '1a99bf', '#1ab', '#1a99bf0', '#1a99bf\n', ''])
          await expect(sql`insert into categories (user_id, name, colour) values (${userId}, 'Refused', ${colour})`).rejects.toThrow(
            /categories_colour_check/,
          );
      } finally {
        await sql.close();
      }
    });
  });
});

import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { migrateDatabase } from '../../src/storage/migrate';
import { sqlOptions } from '../../src/storage/sql-options';
import { migrateBefore, withDatabase, withEmptyDatabase } from '../fixtures/earlier-migrations';
import { databaseAvailable } from '../fixtures/test-database';

const firstHueMigration = 19;

const slotHues = [
  { slot: 1, hue: 225 },
  { slot: 2, hue: 140 },
  { slot: 3, hue: 82 },
  { slot: 4, hue: 42 },
  { slot: 5, hue: 330 },
  { slot: 6, hue: 185 },
  { slot: 7, hue: 10 },
  { slot: 8, hue: 290 },
  { slot: 9, hue: 240 },
  { slot: 10, hue: 110 },
];

async function seedSlotCategories(sql: SQL): Promise<string> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, created_at, updated_at) values ('slots', 'Slots', now(), now()) returning id`;
  if (user === undefined) throw new Error('no user');
  for (const { slot } of slotHues)
    await sql`insert into categories (user_id, name, colour) values (${user.id}, ${`slot ${slot}`}, ${slot})`;
  await sql`insert into categories (user_id, name, colour, built_in) values (${user.id}, 'Transfer', 10, 'transfer')`;
  return user.id;
}

describe.skipIf(!databaseAvailable)('category hue migration', () => {
  test('a category stored under 1.0 keeps its look: each colour slot becomes its hue, Transfer gets 110, and the hue check replaces the slot check', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, (db) => migrateBefore(db, firstHueMigration));
      const sql = new SQL(sqlOptions(database));
      try {
        const userId = await seedSlotCategories(sql);
        await withDatabase(database, migrateDatabase);
        expect(await sql`select name, hue, built_in from categories where user_id = ${userId} order by built_in nulls first, hue`).toEqual([
          ...[...slotHues]
            .sort((left, right) => left.hue - right.hue)
            .map(({ slot, hue }) => ({ name: `slot ${slot}`, hue, built_in: null })),
          { name: 'Transfer', hue: 110, built_in: 'transfer' },
        ]);
        expect(
          await sql`select column_name from information_schema.columns
            where table_schema = 'public' and table_name = 'categories' and column_name in ('colour', 'hue')`,
        ).toEqual([{ column_name: 'hue' }]);
        expect(
          await sql`select conname from pg_constraint where conrelid = 'categories'::regclass and contype = 'c' order by conname`,
        ).toEqual([{ conname: 'categories_built_in_check' }, { conname: 'categories_hue_check' }]);
        for (const hue of [0, 359]) await sql`insert into categories (user_id, name, hue) values (${userId}, ${`hue ${hue}`}, ${hue})`;
        for (const hue of [-1, 360])
          await expect(sql`insert into categories (user_id, name, hue) values (${userId}, 'Out of range', ${hue})`).rejects.toThrow(
            /categories_hue_check/,
          );
      } finally {
        await sql.close();
      }
    });
  });
});

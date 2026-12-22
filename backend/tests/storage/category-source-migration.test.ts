import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { assignmentSources, sortingModels } from '../../src/categories/sorting-kinds';
import { migrateDatabase } from '../../src/storage/migrate';
import { sqlOptions } from '../../src/storage/sql-options';
import { migrateBefore, withDatabase, withEmptyDatabase } from '../fixtures/earlier-migrations';
import { seedBareUser, seedHeldData } from '../fixtures/held-data';
import { databaseAvailable } from '../fixtures/test-database';

const firstSourceMigration = 21;

async function seedAssignment(sql: SQL): Promise<{ userId: string; categoryId: string }> {
  const userId = await seedBareUser(sql, 'alice');
  await seedHeldData(sql, userId, 'alice-login');
  const [category]: { id: string }[] = await sql`insert into categories (user_id, name, hue) values (${userId}, 'Food', 225) returning id`;
  if (category === undefined) throw new Error('no category');
  await sql`insert into booking_categories (user_id, booking_id, category_id) select ${userId}, id, ${category.id} from bookings`;
  return { userId, categoryId: category.id };
}

describe.skipIf(!databaseAvailable)('category source migration', () => {
  test('an assignment stored under 1.1 becomes one by hand, nobody has suggestions, refusals or a sorting state, and the new columns take only the listed values', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, (db) => migrateBefore(db, firstSourceMigration));
      const sql = new SQL(sqlOptions(database));
      try {
        const { userId, categoryId } = await seedAssignment(sql);
        await withDatabase(database, migrateDatabase);
        expect(await sql`select user_id, category_id, source from booking_categories`).toEqual([
          { user_id: userId, category_id: categoryId, source: 'user' },
        ]);
        for (const table of ['category_suggestions', 'category_refusals', 'category_sorting'])
          expect(await sql`select * from ${sql(table)}`).toEqual([]);

        for (const source of assignmentSources) await sql`update booking_categories set source = ${source}`;
        await expect(sql`update booking_categories set source = 'rule'`).rejects.toThrow(/booking_categories_source_check/);
        await sql`insert into category_sorting (user_id) values (${userId})`;
        expect(await sql`select enabled, ran_at, model, set_count, suggested_count from category_sorting`).toEqual([
          { enabled: true, ran_at: null, model: null, set_count: 0, suggested_count: 0 },
        ]);
        for (const model of sortingModels) await sql`update category_sorting set model = ${model}`;
        await expect(sql`update category_sorting set model = 'ready'`).rejects.toThrow(/category_sorting_model_check/);
      } finally {
        await sql.close();
      }
    });
  });
});

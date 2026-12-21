import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SQL } from 'bun';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { migrateDatabase } from '../../src/storage/migrate';
import { sqlOptions } from '../../src/storage/sql-options';
import { databaseAvailable, testDatabaseServer } from '../fixtures/test-database';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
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

interface Journal {
  readonly entries: readonly { readonly idx: number }[];
}

async function withEmptyDatabase(run: (database: DatabaseSettings) => Promise<void>): Promise<void> {
  const server = testDatabaseServer();
  const name = `fylgja_test_${randomBytes(8).toString('hex')}`;
  const admin = new SQL(sqlOptions(server));
  try {
    await admin.unsafe(`create database ${name}`);
    await run({ ...server, name });
  } finally {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.close();
  }
}

async function withDatabase(database: DatabaseSettings, run: (db: Database) => Promise<void>): Promise<void> {
  const db = openDatabase(database);
  try {
    await run(db);
  } finally {
    await closeDatabase(db);
  }
}

async function migrateBeforeHue(db: Database): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'fylgja-migrations-'));
  try {
    cpSync(migrationsFolder, folder, { recursive: true });
    const journalFile = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as Journal;
    const entries = journal.entries.filter((entry) => entry.idx < firstHueMigration);
    expect(entries.length).toBe(firstHueMigration);
    writeFileSync(journalFile, JSON.stringify({ ...journal, entries }));
    await migrate(db, { migrationsFolder: folder });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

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
      await withDatabase(database, migrateBeforeHue);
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

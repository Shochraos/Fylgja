import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SQL } from 'bun';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { migrateDatabase } from '../../src/storage/migrate';
import { sqlOptions } from '../../src/storage/sql-options';
import { testDatabaseServer } from './test-database';

const migrations = fileURLToPath(new URL('../../drizzle', import.meta.url));

function migrationsThrough(lastTag: string): string {
  const journal = JSON.parse(readFileSync(join(migrations, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (last < 0) throw new Error('no such migration');
  const entries = journal.entries.slice(0, last + 1);
  const folder = mkdtempSync(join(tmpdir(), 'ft-migrations-'));
  mkdirSync(join(folder, 'meta'));
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) copyFileSync(join(migrations, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  return folder;
}

export async function withDatabaseAtMigration(lastTag: string, run: (database: DatabaseSettings) => Promise<void>): Promise<void> {
  const server = testDatabaseServer();
  const name = `ft_test_${randomBytes(8).toString('hex')}`;
  const admin = new SQL(sqlOptions(server));
  const folder = migrationsThrough(lastTag);
  try {
    await admin.unsafe(`create database ${name}`);
    const database = { ...server, name };
    const db = openDatabase(database);
    try {
      await migrate(db, { migrationsFolder: folder });
    } finally {
      await closeDatabase(db);
    }
    await run(database);
  } finally {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

export async function migrateFully(database: DatabaseSettings): Promise<void> {
  const db = openDatabase(database);
  try {
    await migrateDatabase(db);
  } finally {
    await closeDatabase(db);
  }
}

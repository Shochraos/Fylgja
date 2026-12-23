import { expect } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SQL } from 'bun';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { sqlOptions } from '../../src/storage/sql-options';
import { testDatabaseServer } from './test-database';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

interface Journal {
  readonly entries: readonly { readonly idx: number }[];
}

export async function withEmptyDatabase(run: (database: DatabaseSettings) => Promise<void>): Promise<void> {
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

export async function withDatabase(database: DatabaseSettings, run: (db: Database) => Promise<void>): Promise<void> {
  const db = openDatabase(database);
  try {
    await run(db);
  } finally {
    await closeDatabase(db);
  }
}

/** Migrates with every migration before the one at this position of the journal. */
export async function migrateBefore(db: Database, position: number): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'fylgja-migrations-'));
  try {
    cpSync(migrationsFolder, folder, { recursive: true });
    const journalFile = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as Journal;
    const entries = journal.entries.filter((entry) => entry.idx < position);
    expect(entries.length).toBe(position);
    writeFileSync(journalFile, JSON.stringify({ ...journal, entries }));
    await migrate(db, { migrationsFolder: folder });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

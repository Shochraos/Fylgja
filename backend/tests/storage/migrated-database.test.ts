import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase } from '../../src/storage/database';
import { openMigratedDatabase } from '../../src/storage/migrated-database';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

test('answers undefined for a database that cannot be reached', async () => {
  const socketDirectory = mkdtempSync(join(tmpdir(), 'ft-no-pg-'));
  try {
    const missing = { ...unusedDatabase, host: socketDirectory, name: 'missing' };
    expect(await openMigratedDatabase(missing)).toBeUndefined();
  } finally {
    rmSync(socketDirectory, { recursive: true, force: true });
  }
});

test('answers undefined when the client refuses its settings', async () => {
  expect(await openMigratedDatabase({ ...unusedDatabase, port: 70_000 })).toBeUndefined();
});

describe.skipIf(!databaseAvailable)('openMigratedDatabase', () => {
  test('opens and migrates a fresh database', async () => {
    await withTestDatabase(async (database) => {
      const db = await openMigratedDatabase(database);
      if (db === undefined) throw new Error('not opened');
      try {
        await withClient(database, async (sql) => {
          expect(await sql`select to_regclass('users') is not null as present`).toEqual([{ present: true }]);
          expect(await sql`select to_regclass('app_settings') as name`).toEqual([{ name: null }]);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});

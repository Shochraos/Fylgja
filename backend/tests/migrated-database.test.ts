import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase } from '../src/storage/database';
import { openMigratedDatabase } from '../src/storage/migrated-database';
import { withClient } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

test('answers undefined for a database that cannot be reached', async () => {
  const socketDirectory = mkdtempSync(join(tmpdir(), 'ft-no-pg-'));
  try {
    const url = `postgres://postgres@localhost/missing?host=${encodeURIComponent(socketDirectory)}`;
    expect(await openMigratedDatabase(url)).toBeUndefined();
  } finally {
    rmSync(socketDirectory, { recursive: true, force: true });
  }
});

test('answers undefined for a URL the client refuses', async () => {
  expect(await openMigratedDatabase('not a url')).toBeUndefined();
});

describe.skipIf(!databaseAvailable)('openMigratedDatabase', () => {
  test('opens and migrates a fresh database', async () => {
    await withTestDatabase(async (url) => {
      const db = await openMigratedDatabase(url);
      if (db === undefined) throw new Error('not opened');
      try {
        await withClient(url, async (sql) => {
          const rows: { id: number }[] = await sql`select id from app_settings`;
          expect(rows).toEqual([{ id: 1 }]);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});

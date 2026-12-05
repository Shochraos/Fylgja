import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabase } from '../src/storage/database';
import { openMigratedDatabase } from '../src/storage/migrated-database';
import { withClient } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

test('answers undefined for a database that cannot be reached', async () => {
  const socketDirectory = mkdtempSync(join(tmpdir(), 'ft-no-pg-'));
  try {
    const missing = { host: socketDirectory, port: 5432, name: 'missing', user: 'postgres', password: 'unused' };
    expect(await openMigratedDatabase(missing)).toBeUndefined();
  } finally {
    rmSync(socketDirectory, { recursive: true, force: true });
  }
});

const migratedDatabaseModule = fileURLToPath(new URL('../src/storage/migrated-database.ts', import.meta.url));

test('answers undefined when the client refuses its pool size', async () => {
  const code = `import { openMigratedDatabase } from ${JSON.stringify(migratedDatabaseModule)};
const settings = { host: '127.0.0.1', port: 1, name: 'unused', user: 'unused', password: 'unused' };
console.log(String(await openMigratedDatabase(settings)));`;
  const child = Bun.spawn([process.execPath, '--no-env-file', '-e', code], {
    env: { PATH: process.env.PATH ?? '', DATABASE_URL: 'postgres://old@127.0.0.1:1/old?max=1' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [text, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(exitCode).toBe(0);
  expect(text.trim()).toBe('undefined');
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

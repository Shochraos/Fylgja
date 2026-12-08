import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresReadableAccounts } from '../../src/storage/postgres-readable-accounts';
import { seedBareUser, seedHeldData } from '../fixtures/held-data';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

async function withReadableAccounts(run: (readable: PostgresReadableAccounts, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    await withClient(database, async (sql) => {
      const db = openDatabase(database);
      try {
        await run(new PostgresReadableAccounts(db), sql);
      } finally {
        await closeDatabase(db);
      }
    });
  });
}

describe.skipIf(!databaseAvailable)('PostgresReadableAccounts', () => {
  test('a user without access rows reads an empty map', async () => {
    await withReadableAccounts(async (readable, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      expect(await readable.currencies(userId)).toEqual(new Map());
    });
  });

  test('owner and viewer rows are included with their currency and another user account is not', async () => {
    await withReadableAccounts(async (readable, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const carol = await seedBareUser(sql, 'carol');
      const owned = await seedHeldData(sql, alice, 'alice-login');
      const shared = await seedHeldData(sql, bob, 'bob-login');
      const other = await seedHeldData(sql, carol, 'carol-login');
      await sql`update accounts set currency = 'USD' where id = ${shared.accountId}`;
      await sql`insert into account_access (account_id, user_id, role) values (${shared.accountId}, ${alice}, 'viewer')`;
      const expected = new Map([
        [owned.accountId, 'EUR'],
        [shared.accountId, 'USD'],
      ]);
      expect(await readable.currencies(alice)).toEqual(expected);
      expect(await readable.currencies(alice.toUpperCase())).toEqual(expected);
      expect((await readable.currencies(alice)).has(other.accountId)).toBe(false);
      expect(await readable.currencies(carol)).toEqual(new Map([[other.accountId, 'EUR']]));
    });
  });
});

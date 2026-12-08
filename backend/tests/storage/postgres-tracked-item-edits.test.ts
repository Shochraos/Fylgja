import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { ListedEntry } from '../../src/banking/listed-entry';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresLoginRuns } from '../../src/storage/postgres-login-runs';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { eachTable, rowCounts, seedBareUser, seedHeldData, withHeldLock } from '../fixtures/held-data';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const listedAt = new Date('2026-02-01T10:00:00.000Z');
const missing = '00000000-0000-4000-8000-000000000000';

const listing: readonly ListedEntry<unknown>[] = [
  {
    labels: {},
    entryKind: 'account',
    iban: 'DE57500105170000000042',
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'checking',
    supported: true,
  },
  { labels: {}, entryKind: 'depot', iban: null, depotNumber: '0000000045', currency: 'EUR', bankKind: 'depot', supported: true },
];

interface Fixture {
  readonly db: Database;
  readonly sql: SQL;
  readonly edits: PostgresTrackedItemEdits;
}

async function withEdits(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run({ db, sql, edits: new PostgresTrackedItemEdits(db) }));
    } finally {
      await closeDatabase(db);
    }
  });
}

describe.skipIf(!databaseAvailable)('postgres tracked item edits', () => {
  test('updates change the display name and the kind and leave the rest', async () => {
    await withEdits(async ({ sql, edits: items }) => {
      const alice = await seedBareUser(sql, 'alice');
      const { accountId: account, depotId } = await seedHeldData(sql, alice, 'first');
      expect(await items.updateAccount(account, { kind: 'savings' })).toBe('done');
      expect(await items.updateAccount(account, { displayName: 'Daily' })).toBe('done');
      expect(await items.updateAccount(account, {})).toBe('done');
      expect(await items.updateDepot(depotId, { displayName: 'Shares' })).toBe('done');
      expect(await items.updateDepot(depotId, {})).toBe('done');
      expect(await sql`select display_name, kind from accounts`).toEqual([{ display_name: 'Daily', kind: 'savings' }]);
      expect(await sql`select display_name from depots`).toEqual([{ display_name: 'Shares' }]);
      for (const id of [missing, 'not-a-uuid']) {
        expect(await items.updateAccount(id, { displayName: 'x' })).toBe('notFound');
        expect(await items.updateAccount(id, {})).toBe('notFound');
        expect(await items.updateDepot(id, { displayName: 'x' })).toBe('notFound');
        expect(await items.updateDepot(id, {})).toBe('notFound');
      }
    });
  });

  test('an empty change of a detached account a co-owner owns is done', async () => {
    await withEdits(async ({ sql, edits: items }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const held = await seedHeldData(sql, alice, 'first');
      await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${bob}, 'owner')`;
      await sql`update accounts set login_id = null where id = ${held.accountId}`;
      expect(await items.updateAccount(held.accountId, {})).toBe('done');
      expect(await items.updateAccount(held.accountId.toUpperCase(), {})).toBe('done');
    });
  });

  test('removing an account or a depot deletes its history and nothing else', async () => {
    await withEdits(async ({ db, sql, edits: items }) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'first');
      const other = await seedHeldData(sql, alice, 'second');
      await new PostgresLoginRuns(db).replaceListing(held.loginId, listing, listedAt);
      expect(await items.accountLogin(held.accountId)).toBe(held.loginId);
      expect(await items.depotLogin(held.depotId)).toBe(held.loginId);
      expect(await items.removeAccount(alice, held.accountId)).toBe('done');
      expect(await rowCounts(sql)).toEqual(
        eachTable(2, {
          accounts: 1,
          sync_runs: 1,
          bookings: 1,
          pending_bookings: 1,
          balance_snapshots: 1,
          closing_balances: 1,
          sync_state: 1,
          account_access: 1,
        }),
      );
      expect(await items.removeDepot(held.depotId)).toBe('done');
      expect(await rowCounts(sql)).toEqual(eachTable(1, { bank_logins: 2 }));
      expect(await sql`select id from accounts`).toEqual([{ id: other.accountId }]);
      expect(await sql`select id from depots`).toEqual([{ id: other.depotId }]);
      expect(await sql`select count(*)::int as n from bank_login_listing`).toEqual([{ n: listing.length }]);
      for (const id of [held.accountId, missing, 'not-a-uuid']) {
        expect(await items.removeAccount(alice, id)).toBe('notFound');
        expect(await items.accountLogin(id)).toBeUndefined();
      }
      for (const id of [held.depotId, missing, 'not-a-uuid']) {
        expect(await items.removeDepot(id)).toBe('notFound');
        expect(await items.depotLogin(id)).toBeUndefined();
      }
    });
  });

  test('an account without a login answers undefined for its login and its last owner removes it with its history', async () => {
    await withEdits(async ({ sql, edits: items }) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'first');
      await sql`update accounts set login_id = null where id = ${held.accountId}`;
      expect(await items.accountLogin(held.accountId)).toBeUndefined();
      expect(await items.removeAccount(alice, held.accountId)).toBe('done');
      expect(await rowCounts(sql)).toEqual(
        eachTable(0, { bank_logins: 1, depots: 1, depot_access: 1, depot_statements: 1, depot_holdings: 1 }),
      );
    });
  });

  test('removal answers syncRunning while a sync holds the login or account lock', async () => {
    await withEdits(async ({ sql, edits: items }) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'first');
      await withHeldLock(sql, `finance-tracker-login:${held.loginKey}`, async () => {
        expect(await items.removeAccount(alice, held.accountId)).toBe('syncRunning');
        expect(await items.removeDepot(held.depotId)).toBe('syncRunning');
      });
      await withHeldLock(sql, `finance-tracker:${held.accountKey}`, async () => {
        expect(await items.removeAccount(alice, held.accountId)).toBe('syncRunning');
      });
      expect(await rowCounts(sql)).toEqual(eachTable(1));
    });
  });
});

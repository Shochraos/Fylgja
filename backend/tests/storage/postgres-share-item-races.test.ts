import { describe, expect, test } from 'bun:test';
import type { Database } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { PostgresShares } from '../../src/storage/postgres-shares';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { newKey } from '../fixtures/postgres-store';
import { coOwnedWithAssignments, grantOf, insertAccess, type ShareFixture, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

type DepotRemoval = (fixture: ShareFixture) => (db: Database) => Promise<string>;

const depotRemovals: readonly (readonly [string, DepotRemoval])[] = [
  [
    'removeDepot',
    ({ items }) =>
      (db) =>
        new PostgresTrackedItemEdits(db).removeDepot(items.depot),
  ],
  [
    'login deletion',
    ({ alice }) =>
      async (db) =>
        new PostgresBankLogins(db, new PostgresBankCredentials(db, await newKey())).remove(alice.userId, alice.held.loginId),
  ],
];

async function depotRows(fixture: ShareFixture): Promise<unknown> {
  const { sql, items } = fixture;
  return sql`
    select (select count(*)::int from depots where id = ${items.depot}) as depots,
      (select count(*)::int from depot_access where depot_id = ${items.depot}) as rows`;
}

describe.skipIf(!databaseAvailable)('PostgresShares racing item deletion', () => {
  test('revoking while the last owner deletes the account answers notFound or done, never 500', async () => {
    await withShares(async (fixture) => {
      const { sql, race, alice, carol, items } = fixture;
      await coOwnedWithAssignments(fixture);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from account_access where account_id = ${items.account} and user_id = ${carol} for update`,
        (db) => new PostgresShares(db).revoke('account', alice.userId, items.account, carol),
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, items.account),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await sql`select count(*)::int as n from accounts where id = ${items.account}`).toEqual([{ n: 0 }]);
    });
  });

  test('revoking one co-owner while the holder detaches keeps the account for the other co-owner', async () => {
    await withShares(async (fixture) => {
      const { sql, race, alice, bob, carol, items } = fixture;
      await coOwnedWithAssignments(fixture);
      await insertAccess(sql, 'account', items.account, bob.userId, 'owner', alice.userId);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from account_access where account_id = ${items.account} and user_id = ${carol} for update`,
        (db) => new PostgresShares(db).revoke('account', alice.userId, items.account, carol),
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, items.account),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await sql`select login_id from accounts where id = ${items.account}`).toEqual([{ login_id: null }]);
      expect(await sql`select user_id, role from account_access where account_id = ${items.account}`).toEqual([
        { user_id: bob.userId, role: 'owner' },
      ]);
    });
  });

  test('granting while the last owner deletes the account answers notFound, never 500', async () => {
    await withShares(async ({ sql, race, alice, items }) => {
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from accounts where id = ${items.account} for update`,
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, items.account),
        grantOf('account', alice.userId, items.account, 'carol'),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'notFound' }]);
      expect(await sql`select count(*)::int as n from account_access where account_id = ${items.account}`).toEqual([{ n: 0 }]);
    });
  });

  test.each(depotRemovals)('a depot grant holding the depot before %s commits and the depot goes with its rows', async (_, removal) => {
    await withShares(async (fixture) => {
      const { race, alice, carol, items } = fixture;
      const results = await raceWhileHeld(
        race,
        (holder) => holder`insert into depot_access (depot_id, user_id, role) values (${items.depot}, ${carol}, 'viewer')`,
        grantOf('depot', alice.userId, items.depot, 'carol'),
        removal(fixture),
        'rollback',
      );
      expect(outcomes(results)).toEqual([{ kind: 'granted', share: expect.objectContaining({ userId: carol }) }, 'done']);
      expect(await depotRows(fixture)).toEqual([{ depots: 0, rows: 0 }]);
    });
  });

  test.each(depotRemovals)('a depot grant waiting behind %s answers notFound', async (_, removal) => {
    await withShares(async (fixture) => {
      const { race, alice, items } = fixture;
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from depots where id = ${items.depot} for update`,
        removal(fixture),
        grantOf('depot', alice.userId, items.depot, 'carol'),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'notFound' }]);
      expect(await depotRows(fixture)).toEqual([{ depots: 0, rows: 0 }]);
    });
  });
});

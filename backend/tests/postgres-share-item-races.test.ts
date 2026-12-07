import { describe, expect, test } from 'bun:test';
import { PostgresShares } from '../src/storage/postgres-shares';
import { PostgresTrackedItems } from '../src/storage/postgres-tracked-items';
import { outcomes, raceWhileHeld } from './fixtures/held-transaction-race';
import { coOwnedWithAssignments, grantOf, withShares } from './fixtures/share-data';
import { databaseAvailable } from './fixtures/test-database';

describe.skipIf(!databaseAvailable)('PostgresShares racing item deletion', () => {
  test('revoking while the last owner deletes the account answers notFound or done, never 500', async () => {
    await withShares(async (fixture) => {
      const { sql, race, alice, carol, items } = fixture;
      await coOwnedWithAssignments(fixture);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from account_access where account_id = ${items.account} and user_id = ${carol} for update`,
        (db) => new PostgresShares(db).revoke('account', alice.userId, items.account, carol),
        (db) => new PostgresTrackedItems(db).removeAccount(items.account),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await sql`select count(*)::int as n from accounts where id = ${items.account}`).toEqual([{ n: 0 }]);
    });
  });

  test('granting while the last owner deletes the account answers notFound, never 500', async () => {
    await withShares(async ({ sql, race, alice, items }) => {
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from accounts where id = ${items.account} for update`,
        (db) => new PostgresTrackedItems(db).removeAccount(items.account),
        grantOf('account', alice.userId, items.account, 'carol'),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'notFound' }]);
      expect(await sql`select count(*)::int as n from account_access where account_id = ${items.account}`).toEqual([{ n: 0 }]);
    });
  });
});

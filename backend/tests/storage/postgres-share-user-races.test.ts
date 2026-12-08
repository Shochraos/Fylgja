import { describe, expect, test } from 'bun:test';
import type { Database } from '../../src/storage/database';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { outcomeOf, outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { accessRows, grantOf, insertAccess, shareKinds, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';
import { writeWhileDeletionOpen } from '../fixtures/user-lock-race';

const highAdmin = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
const lowTarget = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-12-06T10:00:00.000Z');

const adminWrites: readonly (readonly [string, (db: Database) => Promise<string>])[] = [
  ['deleteUser', (db) => new PostgresUserAdminStore(db).deleteUser(lowTarget)],
  ['setDisabled', (db) => new PostgresUserAdminStore(db).setDisabled(lowTarget, true, now)],
];

describe.skipIf(!databaseAvailable)('PostgresShares racing user changes', () => {
  test.each(shareKinds)('granting to a user being deleted fails cleanly (%s)', async (kind) => {
    await withShares(async ({ race, alice, carol, items }) => {
      const [deletion, write] = await writeWhileDeletionOpen(race, carol, grantOf(kind, alice.userId, items[kind], 'carol'));
      expect([deletion, outcomeOf(write)]).toEqual(['done', { kind: 'userNotFound' }]);
    });
  });

  test.each(shareKinds)('granting while the granting user is deleted answers notFound (%s)', async (kind) => {
    await withShares(async ({ race, alice, items }) => {
      const [deletion, write] = await writeWhileDeletionOpen(race, alice.userId, grantOf(kind, alice.userId, items[kind], 'carol'));
      expect([deletion, outcomeOf(write)]).toEqual(['done', { kind: 'notFound' }]);
    });
  });

  test.each(adminWrites)('a grant by an admin whose id sorts above the target does not deadlock with %s', async (_, write) => {
    await withShares(async ({ sql, race, items }) => {
      await sql`
        insert into users (id, username, display_name, is_admin, created_at, updated_at)
        values (${highAdmin}, 'zed', 'zed', true, now(), now()), (${lowTarget}, 'low', 'low', false, now(), now())`;
      await insertAccess(sql, 'depot', items.depot, highAdmin, 'owner');
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select id from users where id = ${lowTarget} for key share`,
        write,
        grantOf('depot', highAdmin, items.depot, 'low'),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'granted', share: expect.objectContaining({ userId: lowTarget }) }]);
    });
  });

  test.each(shareKinds)('a grant waiting while the recipient is disabled answers userNotFound (%s)', async (kind) => {
    await withShares(async ({ sql, race, alice, carol, items }) => {
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select id from users where id = ${carol} for update`,
        (db) => new PostgresUserAdminStore(db).setDisabled(carol, true, now),
        grantOf(kind, alice.userId, items[kind], 'carol'),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'userNotFound' }]);
      expect((await accessRows(sql, kind, items[kind])).map((row) => row.user_id)).toEqual([alice.userId]);
    });
  });
});

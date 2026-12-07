import { describe, expect, test } from 'bun:test';
import { outcomeOf } from './fixtures/held-transaction-race';
import { grantOf, shareKinds, withShares } from './fixtures/share-data';
import { databaseAvailable } from './fixtures/test-database';
import { writeWhileDeletionOpen } from './fixtures/user-lock-race';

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
});

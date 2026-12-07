import { describe, expect, test } from 'bun:test';
import type { ShareKind } from '../src/access/share-rules';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { PostgresCategories } from '../src/storage/postgres-categories';
import { PostgresShares } from '../src/storage/postgres-shares';
import { PostgresTrackedItems } from '../src/storage/postgres-tracked-items';
import { outcomeOf, outcomes, raceWhileHeld } from './fixtures/held-transaction-race';
import { seedBookings } from './fixtures/read-api-data';
import {
  accessRows,
  assignedBookings,
  categoryOf,
  grantedAt,
  heldIban,
  insertAccess,
  type ShareFixture,
  seedOwnLogin,
  seedUsers,
  shareKinds,
  withShares,
} from './fixtures/share-data';
import { databaseAvailable } from './fixtures/test-database';
import { writeWhileDeletionOpen } from './fixtures/user-lock-race';

const days = [
  { bookingDate: '2026-01-05', amountMinor: -100n },
  { bookingDate: '2026-01-06', amountMinor: -200n },
];

function grantOf(kind: ShareKind, callerId: string, itemId: string, username: string, role: 'owner' | 'viewer' = 'viewer') {
  return (db: Database) => new PostgresShares(db).grant(kind, callerId, itemId, { username, role }, grantedAt);
}

async function coOwnedWithAssignments({ sql, db, alice, carol, items }: ShareFixture): Promise<{ fresh: string; food: string }> {
  const [existing, fresh] = await seedBookings(sql, items.account, days);
  if (existing === undefined || fresh === undefined) throw new Error('no seed');
  await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
  const categories = new PostgresCategories(db);
  const food = await categoryOf(categories, carol);
  expect(await categories.assign(carol, [existing], food)).toBe('done');
  return { fresh, food };
}

function outcomeKinds(results: readonly PromiseSettledResult<{ readonly kind: string }>[]): string[] {
  return results
    .map(outcomeOf)
    .map((outcome) => ('kind' in outcome ? outcome.kind : `rejected ${outcome.rejected}`))
    .sort();
}

describe.skipIf(!databaseAvailable)('PostgresShares races', () => {
  test('co-ownership grant and tracking of the same IBAN never both succeed', async () => {
    await withShares(async ({ sql, race, alice, carol, items }) => {
      const loginId = await seedOwnLogin(sql, carol, heldIban);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`insert into account_access (account_id, user_id, role) values (${items.account}, ${carol}, 'viewer')`,
        grantOf('account', alice.userId, items.account, 'carol', 'owner'),
        (db) => new PostgresTrackedItems(db).trackAccount(carol, loginId, { iban: heldIban, displayName: 'Joint', kind: 'checking' }),
        'rollback',
      );
      expect(outcomeKinds(results)).toEqual(['alreadyTracked', 'granted']);
      expect(
        await sql`
        select count(*)::int as n from account_access join accounts on accounts.id = account_access.account_id
        where account_access.user_id = ${carol} and account_access.role = 'owner' and accounts.iban = ${heldIban}`,
      ).toEqual([{ n: 1 }]);
    });
  });

  test.each(['demotion', 'revocation'] as const)('an assignment racing a %s leaves no assignment behind and no deadlock', async (write) => {
    await withShares(async (fixture) => {
      const { sql, race, alice, carol, items } = fixture;
      const { fresh, food } = await coOwnedWithAssignments(fixture);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`insert into booking_categories (user_id, booking_id, category_id) values (${carol}, ${fresh}, ${food})`,
        (db) => new PostgresCategories(db).assign(carol, [fresh], food),
        (db) =>
          write === 'demotion'
            ? new PostgresShares(db).change('account', alice.userId, items.account, carol, 'viewer')
            : new PostgresShares(db).revoke('account', alice.userId, items.account, carol),
        'rollback',
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
    });
  });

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

  test.each(['read committed', 'repeatable read'])('two grants at the limit admit one under a %s default', async (isolation) => {
    await withShares(async ({ sql, race, alice, items }) => {
      await sql.unsafe(`alter database ${race.database.name} set default_transaction_isolation = '${isolation}'`);
      const db = openDatabase(race.database);
      try {
        const viewers = await seedUsers(sql, 18);
        for (const kind of shareKinds) {
          for (const viewer of viewers) await insertAccess(sql, kind, items[kind], viewer, 'viewer');
          const results = await raceWhileHeld(
            { ...race, db },
            (holder) => holder`select id from users where id = ${alice.userId} for update`,
            grantOf(kind, alice.userId, items[kind], 'bob'),
            grantOf(kind, alice.userId, items[kind], 'carol'),
          );
          expect(outcomeKinds(results)).toEqual(['granted', 'shareLimitReached']);
          expect(await accessRows(sql, kind, items[kind])).toHaveLength(20);
        }
      } finally {
        await closeDatabase(db);
      }
    });
  });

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

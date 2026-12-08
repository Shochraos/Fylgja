import { describe, expect, test } from 'bun:test';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresShares } from '../../src/storage/postgres-shares';
import { PostgresTrackedItems } from '../../src/storage/postgres-tracked-items';
import { advisoryWaiters, outcomeKinds, outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import {
  accessRows,
  assignedBookings,
  coOwnedWithAssignments,
  grantOf,
  heldIban,
  insertAccess,
  seedOwnLogin,
  seedUsers,
  shareKinds,
  withShares,
} from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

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

  test('tracking that takes the IBAN first makes the co-ownership grant ibanTracked', async () => {
    await withShares(async ({ sql, race, alice, carol, items }) => {
      const loginId = await seedOwnLogin(sql, carol, heldIban);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select id from users where id = ${carol} for update`,
        (db) => new PostgresTrackedItems(db).trackAccount(carol, loginId, { iban: heldIban, displayName: 'Own', kind: 'checking' }),
        grantOf('account', alice.userId, items.account, 'carol', 'owner'),
        'commit',
        async () => expect(await advisoryWaiters(sql)).toBe(1),
      );
      expect(outcomeKinds(results)).toEqual(['ibanTracked', 'tracked']);
      expect((await accessRows(sql, 'account', items.account)).map((row) => row.user_id)).toEqual([alice.userId]);
    });
  });

  test('tracking with the user id in uppercase takes the same tracking lock as the co-ownership grant', async () => {
    await withShares(async ({ sql, race, alice, carol, items }) => {
      const loginId = await seedOwnLogin(sql, carol, heldIban);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select id from users where id = ${carol} for update`,
        (db) =>
          new PostgresTrackedItems(db).trackAccount(carol.toUpperCase(), loginId, { iban: heldIban, displayName: 'Own', kind: 'checking' }),
        grantOf('account', alice.userId, items.account, 'carol', 'owner'),
        'commit',
        async () => expect(await advisoryWaiters(sql)).toBe(1),
      );
      expect(outcomeKinds(results)).toEqual(['ibanTracked', 'tracked']);
      expect((await accessRows(sql, 'account', items.account)).map((row) => row.user_id)).toEqual([alice.userId]);
    });
  });

  test("a viewer's own track that takes the IBAN first makes the racing promotion ibanTracked", async () => {
    await withShares(async ({ sql, race, alice, carol, items }) => {
      const loginId = await seedOwnLogin(sql, carol, heldIban);
      await insertAccess(sql, 'account', items.account, carol, 'viewer', alice.userId);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select id from users where id = ${carol} for update`,
        (db) => new PostgresTrackedItems(db).trackAccount(carol, loginId, { iban: heldIban, displayName: 'Own', kind: 'checking' }),
        async (db) => ({ kind: await new PostgresShares(db).change('account', alice.userId, items.account, carol, 'owner') }),
        'commit',
        async () => expect(await advisoryWaiters(sql)).toBe(1),
      );
      expect(outcomeKinds(results)).toEqual(['ibanTracked', 'tracked']);
      expect((await accessRows(sql, 'account', items.account)).find((row) => row.user_id === carol)?.role).toBe('viewer');
      expect(await sql`select count(*)::int as n from accounts where login_id = ${loginId}`).toEqual([{ n: 1 }]);
    });
  });

  test('a promotion holding the tracking lock makes the racing track alreadyTracked', async () => {
    await withShares(async ({ sql, race, alice, carol, items }) => {
      const loginId = await seedOwnLogin(sql, carol, heldIban);
      await insertAccess(sql, 'account', items.account, carol, 'viewer', alice.userId);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from account_access where account_id = ${items.account} and user_id = ${carol} for update`,
        (db) => new PostgresShares(db).change('account', alice.userId, items.account, carol, 'owner'),
        (db) => new PostgresTrackedItems(db).trackAccount(carol, loginId, { iban: heldIban, displayName: 'Own', kind: 'checking' }),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'alreadyTracked' }]);
    });
  });
});

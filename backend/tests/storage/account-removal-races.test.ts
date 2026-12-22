import { describe, expect, test } from 'bun:test';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { lockAccountOwners, lockAccountOwnership, lockAccountRows } from '../../src/storage/postgres-account-owner-locks';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';
import { outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { newKey } from '../fixtures/postgres-store';
import { seedBookings } from '../fixtures/read-api-data';
import { accessRows, assignedBookings, categoryOf, insertAccess, type ShareFixture, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';
const readCommitted = { isolationLevel: 'read committed' } as const;

interface Joint {
  readonly bookings: readonly string[];
  readonly aliceFood: string;
  readonly carolFood: string;
}

async function jointAccount(fixture: ShareFixture): Promise<Joint> {
  const { sql, db, alice, bob, carol, items } = fixture;
  const bookings = await seedBookings(sql, items.account, [
    { bookingDate: '2026-01-05', amountMinor: -100n },
    { bookingDate: '2026-01-06', amountMinor: -200n },
  ]);
  await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
  await insertAccess(sql, 'account', items.account, bob.userId, 'viewer', alice.userId);
  const categories = new PostgresCategories(db);
  const aliceFood = await categoryOf(categories, alice.userId);
  const carolFood = await categoryOf(categories, carol);
  if ((await categories.assign(alice.userId, bookings, aliceFood)) !== 'done') throw new Error('no assignment');
  if ((await categories.assign(carol, bookings.slice(0, 1), carolFood)) !== 'done') throw new Error('no assignment');
  return { bookings, aliceFood, carolFood };
}

async function owners(fixture: ShareFixture): Promise<string[]> {
  const rows = await accessRows(fixture.sql, 'account', fixture.items.account);
  return rows.map((row) => `${row.user_id} ${row.role}`).sort();
}

type Deletion = (fixture: ShareFixture) => (db: Database) => Promise<string>;

const holderDeletions: readonly (readonly [string, Deletion])[] = [
  [
    'login deletion',
    ({ alice }) =>
      async (db) =>
        new PostgresBankLogins(db, new PostgresBankCredentials(db, await newKey())).remove(alice.userId, alice.held.loginId),
  ],
  [
    'user deletion',
    ({ alice }) =>
      (db) =>
        db.transaction((tx) => deleteUserWithData(tx, alice.userId), readCommitted),
  ],
];

const holderDetaches: readonly (readonly [string, Deletion])[] = [
  [
    'removal',
    ({ alice, items }) =>
      (db) =>
        new PostgresTrackedItemEdits(db).removeAccount(alice.userId, items.account),
  ],
  ...holderDeletions,
];

async function ownerlessAccounts({ sql }: ShareFixture): Promise<unknown[]> {
  return sql`
    select a.id from accounts a
    where not exists (select 1 from account_access x where x.account_id = a.id and x.role = 'owner')`;
}

describe.skipIf(!databaseAvailable)('account owner locks', () => {
  test('lock account rows by id and return their logins, skipping missing ones', async () => {
    await withShares(async ({ db, sql, alice, bob, items }) => {
      await sql`update accounts set login_id = null where id = ${bob.held.accountId}`;
      const expected = [
        { id: items.account, loginId: alice.held.loginId },
        { id: bob.held.accountId, loginId: null },
      ].sort((left, right) => (left.id < right.id ? -1 : 1));
      await db.transaction(async (tx) => {
        expect(await lockAccountRows(tx, [bob.held.accountId, missing, items.account])).toEqual(expected);
        await expect(sql`select 1 from accounts where id = ${items.account} for update nowait`).rejects.toThrow();
      });
      expect(await db.transaction((tx) => lockAccountRows(tx, []))).toEqual([]);
    });
  });

  test('lock every access row of the accounts and return only owners per account', async () => {
    await withShares(async ({ db, sql, alice, bob, carol, items }) => {
      await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
      await insertAccess(sql, 'account', items.account, bob.userId, 'viewer', alice.userId);
      await db.transaction(async (tx) => {
        const owners = await lockAccountOwners(tx, [items.account, bob.held.accountId, missing]);
        expect(owners).toEqual(
          new Map([
            [items.account, [alice.userId, carol].sort()],
            [bob.held.accountId, [bob.userId]],
            [missing, []],
          ]),
        );
        await expect(
          sql`select 1 from account_access where account_id = ${items.account} and user_id = ${bob.userId} for update nowait`,
        ).rejects.toThrow();
      });
      expect(await db.transaction((tx) => lockAccountOwners(tx, []))).toEqual(new Map());
    });
  });

  test('lock the rows and access rows of every account once, however often an id is given', async () => {
    await withShares(async ({ db, sql, alice, bob, carol, items }) => {
      await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
      await db.transaction(async (tx) => {
        const ownership = await lockAccountOwnership(tx, [items.account, bob.held.accountId, items.account]);
        expect(ownership.accounts).toEqual(
          [
            { id: items.account, loginId: alice.held.loginId },
            { id: bob.held.accountId, loginId: bob.held.loginId },
          ].sort((left, right) => (left.id < right.id ? -1 : 1)),
        );
        expect(ownership.owners).toEqual(
          new Map([
            [items.account, [alice.userId, carol].sort()],
            [bob.held.accountId, [bob.userId]],
          ]),
        );
        await expect(sql`select 1 from accounts where id = ${bob.held.accountId} for update nowait`).rejects.toThrow();
        await expect(
          sql`select 1 from account_access where account_id = ${items.account} and user_id = ${carol} for update nowait`,
        ).rejects.toThrow();
      });
    });
  });
});

describe.skipIf(!databaseAvailable)('removal and deletion racing assignments and co-owner deletions', () => {
  test.each(holderDeletions)(
    '%s detaching while the holder assignment is held does not deadlock with an assignment',
    async (_, deletion) => {
      await withShares(async (fixture) => {
        const { sql, race, alice, carol, items } = fixture;
        const { bookings, carolFood } = await jointAccount(fixture);
        const results = await raceWhileHeld(
          race,
          (holder) =>
            holder`select 1 from booking_categories where user_id = ${alice.userId} and booking_id = ${bookings[0] ?? ''} for update`,
          deletion(fixture),
          (db) => new PostgresCategories(db).assign(carol, bookings, carolFood),
        );
        expect(outcomes(results)).toEqual(['done', 'done']);
        expect(await assignedBookings(sql, carol, items.account)).toEqual([...bookings].sort().map((id) => ({ booking_id: id })));
        expect(await sql`select login_id from accounts where id = ${items.account}`).toEqual([{ login_id: null }]);
      });
    },
  );

  test.each(holderDeletions)('detach during an assignment does not deadlock (%s)', async (_, deletion) => {
    await withShares(async (fixture) => {
      const { sql, race, carol, items } = fixture;
      const { bookings, carolFood } = await jointAccount(fixture);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from booking_categories where user_id = ${carol} and booking_id = ${bookings[0] ?? ''} for update`,
        (db) => new PostgresCategories(db).assign(carol, bookings, carolFood),
        deletion(fixture),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await assignedBookings(sql, carol, items.account)).toEqual([...bookings].sort().map((id) => ({ booking_id: id })));
      expect(await sql`select login_id from accounts where id = ${items.account}`).toEqual([{ login_id: null }]);
    });
  });

  test("the holder's detach racing their own assignment leaves no assignment of theirs behind", async () => {
    await withShares(async (fixture) => {
      const { sql, race, alice, carol, items } = fixture;
      const { bookings, aliceFood } = await jointAccount(fixture);
      const results = await raceWhileHeld(
        race,
        (holder) =>
          holder`select 1 from booking_categories where user_id = ${alice.userId} and booking_id = ${bookings[0] ?? ''} for update`,
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, items.account),
        (db) => new PostgresCategories(db).assign(alice.userId, bookings, aliceFood),
      );
      expect(outcomes(results)).toEqual(['done', 'notFound']);
      expect(await assignedBookings(sql, alice.userId, items.account)).toEqual([]);
      expect(await owners(fixture)).toContain(`${carol} owner`);
    });
  });

  test.each(holderDetaches)(
    "a co-owner's user deletion after the holder's %s locked the account leaves no ownerless account",
    async (_, detach) => {
      await withShares(async (fixture) => {
        const { sql, race, alice, carol, items } = fixture;
        const { bookings } = await jointAccount(fixture);
        const results = await raceWhileHeld(
          race,
          (holder) =>
            holder`select 1 from booking_categories where user_id = ${alice.userId} and booking_id = ${bookings[0] ?? ''} for update`,
          detach(fixture),
          (db) => db.transaction((tx) => deleteUserWithData(tx, carol), readCommitted),
        );
        expect(outcomes(results)).toEqual(['done', 'done']);
        expect(await sql`select count(*)::int as n from accounts where id = ${items.account}`).toEqual([{ n: 0 }]);
        expect(await ownerlessAccounts(fixture)).toEqual([]);
      });
    },
  );

  test.each(holderDetaches)(
    "a co-owner's user deletion before the holder's %s leaves the account deleted, never orphaned",
    async (_, detach) => {
      await withShares(async (fixture) => {
        const { sql, race, carol, items } = fixture;
        const { bookings } = await jointAccount(fixture);
        const results = await raceWhileHeld(
          race,
          (holder) => holder`select 1 from booking_categories where user_id = ${carol} and booking_id = ${bookings[0] ?? ''} for update`,
          (db) => db.transaction((tx) => deleteUserWithData(tx, carol), readCommitted),
          detach(fixture),
        );
        expect(outcomes(results)).toEqual(['done', 'done']);
        expect(await sql`select count(*)::int as n from accounts where id = ${items.account}`).toEqual([{ n: 0 }]);
        expect(await ownerlessAccounts(fixture)).toEqual([]);
      });
    },
  );

  test.each(holderDetaches)(
    "under a repeatable read default an admin deleting the co-owner after the holder's %s locked the account deletes it",
    async (_, detach) => {
      await withShares(async (fixture) => {
        const { sql, race, alice, carol, items } = fixture;
        const { bookings } = await jointAccount(fixture);
        await sql.unsafe(`alter database ${race.database.name} set default_transaction_isolation = 'repeatable read'`);
        const db = openDatabase(race.database);
        try {
          const results = await raceWhileHeld(
            { ...race, db },
            (holder) =>
              holder`select 1 from booking_categories where user_id = ${alice.userId} and booking_id = ${bookings[0] ?? ''} for update`,
            detach(fixture),
            (other) => new PostgresUserAdminStore(other).deleteUser(carol, new Date()),
          );
          expect(outcomes(results)).toEqual(['done', 'done']);
          expect(await sql`select count(*)::int as n from accounts where id = ${items.account}`).toEqual([{ n: 0 }]);
          expect(await ownerlessAccounts(fixture)).toEqual([]);
        } finally {
          await closeDatabase(db);
        }
      });
    },
  );
});

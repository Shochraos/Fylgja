import { describe, expect, test } from 'bun:test';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';
import { seedBareUser, withHeldLock } from '../fixtures/held-data';
import { outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { newKey } from '../fixtures/postgres-store';
import { seedAccount, seedBookings } from '../fixtures/read-api-data';
import { accessRows, assignedBookings, categoryOf, insertAccess, type ShareFixture, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';
const readCommitted = { isolationLevel: 'read committed' } as const;
const journalStart = new Date('2026-12-06T10:00:00.000Z');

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

async function accountState(fixture: ShareFixture): Promise<unknown> {
  const { sql, items } = fixture;
  const [row]: unknown[] = await sql`
    select (select login_id from accounts where id = ${items.account}) as login_id,
      (select count(*)::int from accounts where id = ${items.account}) as accounts,
      (select count(*)::int from bookings where account_id = ${items.account}) as bookings,
      (select count(*)::int from sync_state where account_id = ${items.account}) as sync_state,
      (select count(*)::int from sync_runs where account_id = ${items.account}) as sync_runs,
      (select count(*)::int from account_access where account_id = ${items.account}) as access`;
  return row;
}

async function owners(fixture: ShareFixture): Promise<string[]> {
  const rows = await accessRows(fixture.sql, 'account', fixture.items.account);
  return rows.map((row) => `${row.user_id} ${row.role}`).sort();
}

function removeFor(fixture: ShareFixture, userId: string, accountId = fixture.items.account): Promise<string> {
  return new PostgresTrackedItemEdits(fixture.db).removeAccount(userId, accountId);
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

describe.skipIf(!databaseAvailable)('removing an account for one owner', () => {
  test("the holder's removal detaches a joint account and keeps its history and the co-owner's assignments", async () => {
    await withShares(async (fixture) => {
      const { sql, alice, bob, carol, items } = fixture;
      const { bookings } = await jointAccount(fixture);
      const before = (await accountState(fixture)) as Record<string, unknown>;
      expect(await removeFor(fixture, alice.userId)).toBe('done');
      expect(await accountState(fixture)).toEqual({ ...before, login_id: null, access: 2 });
      expect(await owners(fixture)).toEqual([`${bob.userId} viewer`, `${carol} owner`].sort());
      expect(await assignedBookings(sql, alice.userId, items.account)).toEqual([]);
      expect(await assignedBookings(sql, carol, items.account)).toEqual([{ booking_id: bookings[0] ?? '' }]);
      expect(await sql`select count(*)::int as n from bank_logins where id = ${alice.held.loginId}`).toEqual([{ n: 1 }]);
      expect(await sql`select count(*)::int as n from accounts where login_id = ${alice.held.loginId}`).toEqual([{ n: 0 }]);
    });
  });

  test("a co-owner's removal drops only their row and assignments and leaves the login", async () => {
    await withShares(async (fixture) => {
      const { sql, alice, bob, carol, items } = fixture;
      const { bookings } = await jointAccount(fixture);
      const before = (await accountState(fixture)) as Record<string, unknown>;
      expect(await removeFor(fixture, carol.toUpperCase(), items.account.toUpperCase())).toBe('done');
      expect(await accountState(fixture)).toEqual({ ...before, access: 2 });
      expect(before.login_id).toBe(alice.held.loginId);
      expect(await owners(fixture)).toEqual([`${alice.userId} owner`, `${bob.userId} viewer`].sort());
      expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
      expect(await assignedBookings(sql, alice.userId, items.account)).toEqual([...bookings].sort().map((id) => ({ booking_id: id })));
    });
  });

  test("the last owner's removal deletes the account with its history and every viewer's row", async () => {
    await withShares(async (fixture) => {
      const { sql, alice, bob, items } = fixture;
      await seedBookings(sql, items.account, [{ bookingDate: '2026-01-05', amountMinor: -100n }]);
      await insertAccess(sql, 'account', items.account, bob.userId, 'viewer', alice.userId);
      expect(await removeFor(fixture, alice.userId)).toBe('done');
      expect(await accountState(fixture)).toEqual({ login_id: null, accounts: 0, bookings: 0, sync_state: 0, sync_runs: 0, access: 0 });
      expect(await sql`select count(*)::int as n from accounts`).toEqual([{ n: 1 }]);
    });
  });

  test('the last owner of a detached account deletes it', async () => {
    await withShares(async (fixture) => {
      const { alice, carol } = fixture;
      await jointAccount(fixture);
      expect(await removeFor(fixture, alice.userId)).toBe('done');
      expect(await removeFor(fixture, carol)).toBe('done');
      expect(await accountState(fixture)).toEqual({ login_id: null, accounts: 0, bookings: 0, sync_state: 0, sync_runs: 0, access: 0 });
    });
  });

  test("a detach closes the account's unfinished run as interrupted and leaves the login journal and halt alone", async () => {
    await withShares(async (fixture) => {
      const { sql, alice, items } = fixture;
      await jointAccount(fixture);
      await sql`update bank_logins set run_started_at = ${journalStart}, auth_halted = false where id = ${alice.held.loginId}`;
      await sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${items.account}, now(), '2026-02-01', '2026-02-28')`;
      const sibling = await seedAccount(sql, alice, 'alice-sibling');
      await sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${sibling}, now(), '2026-02-01', '2026-02-28')`;
      expect(await removeFor(fixture, alice.userId)).toBe('done');
      expect(await sql`select result, reason, finished_at from sync_runs where account_id = ${sibling}`).toEqual([
        { result: null, reason: null, finished_at: null },
      ]);
      expect(
        await sql`select result, reason from sync_runs where account_id = ${items.account} and result is distinct from 'complete'`,
      ).toEqual([{ result: 'interrupted', reason: 'interruptedRun' }]);
      expect(await sql`select count(*)::int as n from sync_runs where account_id = ${items.account} and finished_at is null`).toEqual([
        { n: 0 },
      ]);
      expect(await sql`select run_started_at, auth_halted from bank_logins where id = ${alice.held.loginId}`).toEqual([
        { run_started_at: journalStart, auth_halted: false },
      ]);
    });
  });

  test('a viewer, a stranger, an unknown account and a non-UUID answer notFound and change nothing', async () => {
    await withShares(async (fixture) => {
      const { sql, alice, bob, items } = fixture;
      await jointAccount(fixture);
      const stranger = await seedBareUser(sql, 'dave');
      const before = await accountState(fixture);
      for (const [userId, accountId] of [
        [bob.userId, items.account],
        [stranger, items.account],
        [alice.userId, missing],
        [alice.userId, 'not-a-uuid'],
        ['not-a-uuid', items.account],
      ] as const)
        expect(await removeFor(fixture, userId, accountId)).toBe('notFound');
      expect(await accountState(fixture)).toEqual(before);
    });
  });

  test('a viewer or a stranger answers notFound before any sync lock, even while the login or account is busy', async () => {
    await withShares(async (fixture) => {
      const { sql, bob, items } = fixture;
      await jointAccount(fixture);
      const stranger = await seedBareUser(sql, 'dave');
      const [keys]: { login_key: string; account_key: string }[] = await sql`
        select l.login_key, a.account_key from accounts a join bank_logins l on l.id = a.login_id where a.id = ${items.account}`;
      const before = await accountState(fixture);
      for (const key of [`finance-tracker-login:${keys?.login_key}`, `finance-tracker:${keys?.account_key}`])
        await withHeldLock(sql, key, async () => {
          expect(await removeFor(fixture, bob.userId)).toBe('notFound');
          expect(await removeFor(fixture, stranger)).toBe('notFound');
        });
      expect(await accountState(fixture)).toEqual(before);
    });
  });

  test('a busy login or account refuses the detach with syncRunning', async () => {
    await withShares(async (fixture) => {
      const { sql, alice, carol } = fixture;
      await jointAccount(fixture);
      const [keys]: { login_key: string; account_key: string }[] = await sql`
        select l.login_key, a.account_key from accounts a join bank_logins l on l.id = a.login_id where a.id = ${fixture.items.account}`;
      const before = await accountState(fixture);
      const rows = await owners(fixture);
      await withHeldLock(sql, `finance-tracker-login:${keys?.login_key}`, async () => {
        expect(await removeFor(fixture, alice.userId)).toBe('syncRunning');
        expect(await removeFor(fixture, carol)).toBe('syncRunning');
      });
      await withHeldLock(sql, `finance-tracker:${keys?.account_key}`, async () => {
        expect(await removeFor(fixture, alice.userId)).toBe('syncRunning');
      });
      expect(await accountState(fixture)).toEqual(before);
      expect(await owners(fixture)).toEqual(rows);
      expect(await removeFor(fixture, alice.userId)).toBe('done');
      await withHeldLock(sql, `finance-tracker:${keys?.account_key}`, async () => {
        expect(await removeFor(fixture, carol)).toBe('syncRunning');
      });
      expect(await owners(fixture)).toContain(`${carol} owner`);
    });
  });

  test.each(holderDeletions)('%s keeps a joint account detached and deletes a sole-owned one', async (_, deletion) => {
    await withShares(async (fixture) => {
      const { sql, alice, carol, items } = fixture;
      const { bookings } = await jointAccount(fixture);
      const [sole]: { id: string }[] = await sql`
        insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
        values ('alice-sole', '50010517', 'DE89370400440532013000', 'EUR', now(), ${alice.held.loginId}) returning id`;
      await insertAccess(sql, 'account', sole?.id ?? '', alice.userId, 'owner');
      await insertAccess(sql, 'account', sole?.id ?? '', carol, 'viewer', alice.userId);
      await sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${items.account}, now(), '2026-02-01', '2026-02-28')`;
      expect(await deletion(fixture)(fixture.db)).toBe('done');
      expect(await sql`select id, login_id from accounts where id <> ${fixture.bob.held.accountId}`).toEqual([
        { id: items.account, login_id: null },
      ]);
      expect(await owners(fixture)).toEqual([`${fixture.bob.userId} viewer`, `${carol} owner`].sort());
      expect(await assignedBookings(sql, carol, items.account)).toEqual([{ booking_id: bookings[0] ?? '' }]);
      expect(await assignedBookings(sql, alice.userId, items.account)).toEqual([]);
      expect(await sql`select count(*)::int as n from sync_runs where account_id = ${items.account} and finished_at is null`).toEqual([
        { n: 0 },
      ]);
      expect(await sql`select count(*)::int as n from bank_logins where id = ${alice.held.loginId}`).toEqual([{ n: 0 }]);
    });
  });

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
            (other) => new PostgresUserAdminStore(other).deleteUser(carol),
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

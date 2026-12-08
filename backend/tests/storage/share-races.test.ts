import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresShares } from '../../src/storage/postgres-shares';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { PostgresTrackedItems } from '../../src/storage/postgres-tracked-items';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';
import { outcomeKinds, outcomeOf, outcomes, raceWhileHeld, waitingForLocks } from '../fixtures/held-transaction-race';
import { refusalUnderRepeatableRead } from '../fixtures/manual-data';
import { newKey } from '../fixtures/postgres-store';
import {
  accessRows,
  assignedBookings,
  coOwnedWithAssignments,
  grantedAt,
  grantOf,
  heldIban,
  insertAccess,
  type ShareFixture,
  seedOwnLogin,
  seedUsers,
  shareKinds,
  withShares,
} from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

type DepotRemoval = (fixture: ShareFixture) => (db: Database) => Promise<string>;

const highAdmin = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
const lowTarget = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-12-06T10:00:00.000Z');
const readCommitted = { isolationLevel: 'read committed' } as const;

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

const adminWrites: readonly (readonly [string, (db: Database) => Promise<string>])[] = [
  ['deleteUser', (db) => new PostgresUserAdminStore(db).deleteUser(lowTarget)],
  ['setDisabled', (db) => new PostgresUserAdminStore(db).setDisabled(lowTarget, true, now)],
];

function lockedBy(query: string): string {
  if (query.includes('pg_advisory_xact_lock')) return 'tracking lock';
  const verb = /^\s*(select|insert|update|delete)/i.exec(query)?.[1]?.toLowerCase() ?? 'statement';
  const table = /(?:from|into|update)\s+"?([a-z_]+)"?/i.exec(query)?.[1] ?? 'unknown';
  const mode = / for (no key update|key share|update|share)\s*$/i.exec(query.trim())?.[1];
  return `${verb} ${table}${mode === undefined ? '' : ` for ${mode}`}`;
}

async function lockWaits(sql: SQL): Promise<string[]> {
  const rows: { event: string; query: string; behind: string }[] = await sql`
    select waiting.wait_event as event, waiting.query,
      case when exists (
        select 1 from pg_stat_activity blocker
        where blocker.pid = any(pg_blocking_pids(waiting.pid)) and blocker.wait_event_type = 'Lock'
      ) then 'a waiter' else 'the holder' end as behind
    from pg_stat_activity waiting
    where waiting.datname = current_database() and waiting.wait_event_type = 'Lock'`;
  return rows.map(({ event, query, behind }) => `${lockedBy(query)} (${event}) behind ${behind}`).sort();
}

function waitsOn(sql: SQL, expected: readonly string[]): () => Promise<void> {
  return async () => {
    expect(await lockWaits(sql)).toEqual([...expected].sort());
  };
}

async function ownerless(sql: SQL): Promise<unknown[]> {
  return sql`
    select 'account' as kind, id from accounts a
    where not exists (select 1 from account_access x where x.account_id = a.id and x.role = 'owner')
    union all
    select 'depot', id from depots d where not exists (select 1 from depot_access x where x.depot_id = d.id and x.role = 'owner')`;
}

async function depotRows(fixture: ShareFixture): Promise<unknown> {
  const { sql, items } = fixture;
  return sql`
    select (select count(*)::int from depots where id = ${items.depot}) as depots,
      (select count(*)::int from depot_access where depot_id = ${items.depot}) as rows`;
}

async function writeWhileDeletionOpen<R>(
  { database, db, sql }: RaceDatabase,
  userId: string,
  write: (other: Database) => Promise<R>,
  expected: readonly string[],
): Promise<[string, PromiseSettledResult<R>]> {
  const other = openDatabase(database);
  const deleted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deletion = db.transaction(async (tx) => {
    const result = await deleteUserWithData(tx, userId);
    deleted.resolve();
    await release.promise;
    return result;
  }, readCommitted);
  let written: Promise<PromiseSettledResult<R>[]> | undefined;
  try {
    await Promise.race([deleted.promise, deletion]);
    written = Promise.allSettled([write(other)]);
    await waitingForLocks(sql, 1);
    await waitsOn(sql, expected)();
    release.resolve();
    const [settled] = await written;
    if (settled === undefined) throw new Error('no outcome');
    return [await deletion, settled];
  } finally {
    release.resolve();
    await Promise.allSettled([deletion, written]);
    await closeDatabase(other);
  }
}

describe.skipIf(!databaseAvailable)('shares racing tracking and assignments', () => {
  test('co-ownership grant and tracking of the same IBAN never both succeed', async () => {
    await withShares(async ({ sql, race, alice, carol, items }) => {
      const loginId = await seedOwnLogin(sql, carol, heldIban);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`insert into account_access (account_id, user_id, role) values (${items.account}, ${carol}, 'viewer')`,
        grantOf('account', alice.userId, items.account, 'carol', 'owner'),
        (db) => new PostgresTrackedItems(db).trackAccount(carol, loginId, { iban: heldIban, displayName: 'Joint', kind: 'checking' }),
        'rollback',
        waitsOn(sql, ['insert account_access (transactionid) behind the holder', 'tracking lock (advisory) behind a waiter']),
      );
      expect(outcomeKinds(results)).toEqual(['alreadyTracked', 'granted']);
      expect(
        await sql`
        select count(*)::int as n from account_access join accounts on accounts.id = account_access.account_id
        where account_access.user_id = ${carol} and account_access.role = 'owner' and accounts.iban = ${heldIban}`,
      ).toEqual([{ n: 1 }]);
      expect(await ownerless(sql)).toEqual([]);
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
        waitsOn(sql, [
          'insert booking_categories (transactionid) behind the holder',
          'select account_access for update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
      expect(await ownerless(sql)).toEqual([]);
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
            'commit',
            waitsOn(sql, [
              'select users for key share (transactionid) behind the holder',
              'select users for key share (transactionid) behind the holder',
            ]),
          );
          expect(outcomeKinds(results)).toEqual(['granted', 'shareLimitReached']);
          expect(await accessRows(sql, kind, items[kind])).toHaveLength(20);
        }
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test.each([
    ['lowercase', false],
    ['uppercase', true],
  ] as const)(
    'tracking with the user id in %s takes the IBAN first under the tracking lock and makes the co-ownership grant ibanTracked',
    async (_, upper) => {
      await withShares(async ({ sql, race, alice, carol, items }) => {
        const loginId = await seedOwnLogin(sql, carol, heldIban);
        const results = await raceWhileHeld(
          race,
          (holder) => holder`select id from users where id = ${carol} for update`,
          (db) =>
            new PostgresTrackedItems(db).trackAccount(upper ? carol.toUpperCase() : carol, loginId, {
              iban: heldIban,
              displayName: 'Own',
              kind: 'checking',
            }),
          grantOf('account', alice.userId, items.account, 'carol', 'owner'),
          'commit',
          waitsOn(sql, ['insert account_access (transactionid) behind the holder', 'tracking lock (advisory) behind a waiter']),
        );
        expect(outcomeKinds(results)).toEqual(['ibanTracked', 'tracked']);
        expect((await accessRows(sql, 'account', items.account)).map((row) => row.user_id)).toEqual([alice.userId]);
      });
    },
  );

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
        waitsOn(sql, ['insert account_access (transactionid) behind the holder', 'tracking lock (advisory) behind a waiter']),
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
        'commit',
        waitsOn(sql, ['select account_access for update (transactionid) behind the holder', 'tracking lock (advisory) behind a waiter']),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'alreadyTracked' }]);
      expect(await ownerless(sql)).toEqual([]);
    });
  });
});

describe.skipIf(!databaseAvailable)('shares racing item deletion', () => {
  test('revoking while the last owner deletes the account answers done for both, never 500', async () => {
    await withShares(async (fixture) => {
      const { sql, race, alice, carol, items } = fixture;
      await coOwnedWithAssignments(fixture);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from account_access where account_id = ${items.account} and user_id = ${carol} for update`,
        (db) => new PostgresShares(db).revoke('account', alice.userId, items.account, carol),
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, items.account),
        'commit',
        waitsOn(sql, [
          'select account_access for update (transactionid) behind the holder',
          'select accounts for update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await sql`select count(*)::int as n from accounts where id = ${items.account}`).toEqual([{ n: 0 }]);
      expect(await ownerless(sql)).toEqual([]);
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
        'commit',
        waitsOn(sql, [
          'select account_access for update (transactionid) behind the holder',
          'select accounts for update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await sql`select login_id from accounts where id = ${items.account}`).toEqual([{ login_id: null }]);
      expect(await sql`select user_id, role from account_access where account_id = ${items.account}`).toEqual([
        { user_id: bob.userId, role: 'owner' },
      ]);
      expect(await ownerless(sql)).toEqual([]);
    });
  });

  test('granting while the last owner deletes the account answers notFound, never 500', async () => {
    await withShares(async ({ sql, race, alice, items }) => {
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from accounts where id = ${items.account} for update`,
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, items.account),
        grantOf('account', alice.userId, items.account, 'carol'),
        'commit',
        waitsOn(sql, [
          'select accounts for update (transactionid) behind the holder',
          'select accounts for no key update (tuple) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'notFound' }]);
      expect(await sql`select count(*)::int as n from account_access where account_id = ${items.account}`).toEqual([{ n: 0 }]);
      expect(await ownerless(sql)).toEqual([]);
    });
  });

  test.each(depotRemovals)('a depot grant holding the depot before %s commits and the depot goes with its rows', async (_, removal) => {
    await withShares(async (fixture) => {
      const { sql, race, alice, carol, items } = fixture;
      const results = await raceWhileHeld(
        race,
        (holder) => holder`insert into depot_access (depot_id, user_id, role) values (${items.depot}, ${carol}, 'viewer')`,
        grantOf('depot', alice.userId, items.depot, 'carol'),
        removal(fixture),
        'rollback',
        waitsOn(sql, [
          'insert depot_access (transactionid) behind the holder',
          'select depots for update (transactionid) behind the holder',
        ]),
      );
      expect(outcomes(results)).toEqual([{ kind: 'granted', share: expect.objectContaining({ userId: carol }) }, 'done']);
      expect(await depotRows(fixture)).toEqual([{ depots: 0, rows: 0 }]);
      expect(await ownerless(sql)).toEqual([]);
    });
  });

  test.each(depotRemovals)('a depot grant waiting behind %s answers notFound', async (_, removal) => {
    await withShares(async (fixture) => {
      const { sql, race, alice, items } = fixture;
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from depots where id = ${items.depot} for update`,
        removal(fixture),
        grantOf('depot', alice.userId, items.depot, 'carol'),
        'commit',
        waitsOn(sql, [
          'select depots for update (transactionid) behind the holder',
          'select depots for no key update (tuple) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'notFound' }]);
      expect(await depotRows(fixture)).toEqual([{ depots: 0, rows: 0 }]);
      expect(await ownerless(sql)).toEqual([]);
    });
  });
});

describe.skipIf(!databaseAvailable)('shares racing user changes', () => {
  test.each(shareKinds)('granting to a user being deleted fails cleanly (%s)', async (kind) => {
    await withShares(async ({ sql, race, alice, carol, items }) => {
      const [deletion, write] = await writeWhileDeletionOpen(race, carol, grantOf(kind, alice.userId, items[kind], 'carol'), [
        'select users for key share (transactionid) behind the holder',
      ]);
      expect([deletion, outcomeOf(write)]).toEqual(['done', { kind: 'userNotFound' }]);
      expect((await accessRows(sql, kind, items[kind])).map((row) => row.user_id)).toEqual([alice.userId]);
    });
  });

  test.each(shareKinds)('granting while the granting user is deleted answers notFound (%s)', async (kind) => {
    await withShares(async ({ sql, race, alice, items }) => {
      const [deletion, write] = await writeWhileDeletionOpen(race, alice.userId, grantOf(kind, alice.userId, items[kind], 'carol'), [
        'select users for key share (transactionid) behind the holder',
      ]);
      expect([deletion, outcomeOf(write)]).toEqual(['done', { kind: 'notFound' }]);
      expect(await ownerless(sql)).toEqual([]);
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
        'commit',
        waitsOn(sql, ['select users for update (transactionid) behind the holder']),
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
        'commit',
        waitsOn(sql, ['select users for update (transactionid) behind the holder', 'select users for key share (tuple) behind a waiter']),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'userNotFound' }]);
      expect((await accessRows(sql, kind, items[kind])).map((row) => row.user_id)).toEqual([alice.userId]);
    });
  });
});

describe.skipIf(!databaseAvailable)('share write isolation', () => {
  test('every share write refuses a repeatable read transaction and writes nothing', async () => {
    await withShares(async ({ sql, db, alice, bob, items }) => {
      await insertAccess(sql, 'account', items.account, bob.userId, 'viewer');
      const writes = [
        (inner: Database) =>
          new PostgresShares(inner).grant('account', alice.userId, items.account, { username: 'carol', role: 'viewer' }, grantedAt),
        (inner: Database) => new PostgresShares(inner).change('account', alice.userId, items.account, bob.userId, 'viewer'),
        (inner: Database) => new PostgresShares(inner).revoke('account', alice.userId, items.account, bob.userId),
      ];
      for (const write of writes) expect(await refusalUnderRepeatableRead(db, write)).toBe('stateWriteFailed');
      expect(await accessRows(sql, 'account', items.account)).toHaveLength(2);
    });
  });
});

import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { ListedEntry } from '../src/banking/listed-entry';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { LoginRows } from '../src/storage/postgres-login-rows';
import { PostgresLoginRuns } from '../src/storage/postgres-login-runs';
import { type Listing, PostgresTrackedItems, type TrackResult } from '../src/storage/postgres-tracked-items';
import { PostgresUserAdminStore } from '../src/storage/postgres-user-admin';
import { eachTable, type HeldData, rowCounts, seedBareUser, seedHeldData, withHeldLock } from './fixtures/held-data';
import { newKey, withClient } from './fixtures/postgres-store';
import { isLoginLockFor, withStatementHook } from './fixtures/statement-hook';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const ing = '50010517';
const listedAt = new Date('2026-02-01T10:00:00.000Z');
const giro = 'DE57500105170000000042';
const savings = 'DE30500105170000000043';
const missing = '00000000-0000-4000-8000-000000000000';
const heldIban = 'DE02500105170000000000';

interface Fixture {
  readonly db: Database;
  readonly sql: SQL;
  readonly items: PostgresTrackedItems;
  readonly login: (userId: string, entries?: readonly ListedEntry<unknown>[]) => Promise<string>;
}

function account(iban: string, overrides: Partial<ListedEntry<unknown>> = {}): ListedEntry<unknown> {
  return {
    labels: {},
    entryKind: 'account',
    iban,
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'checking',
    supported: true,
    ...overrides,
  };
}

function depot(depotNumber: string, overrides: Partial<ListedEntry<unknown>> = {}): ListedEntry<unknown> {
  return { labels: {}, entryKind: 'depot', iban: null, depotNumber, currency: 'EUR', bankKind: 'depot', supported: true, ...overrides };
}

function numbered(index: number): string {
  return `DE00500105170000${String(index).padStart(6, '0')}`;
}

const standardListing = [
  account(giro),
  account(savings, { bankKind: 'savings' }),
  account('DE03500105170000000044', { bankKind: null }),
  account('DE43500105170000000041', { supported: false }),
  account('DE73500105170000000046', { currency: null }),
  depot('0000000045'),
  depot('0000000047', { supported: false }),
];

async function withItems(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => {
        const runs = new PostgresLoginRuns(db);
        const login = async (userId: string, entries: readonly ListedEntry<unknown>[] = standardListing): Promise<string> => {
          const id = crypto.randomUUID();
          await sql`insert into bank_logins (id, login_key, bank_code, updated_at, user_id) values (${id}, ${id}, ${ing}, now(), ${userId})`;
          await runs.replaceListing(id, entries, listedAt);
          return id;
        };
        await run({ db, sql, items: new PostgresTrackedItems(db), login });
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

async function untilAnotherSessionWaitsOnALock(sql: SQL): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const [row]: { n: number }[] = await sql`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) > 0) return;
    await Bun.sleep(25);
  }
  throw new Error('no session waited on a lock');
}

async function trackedId(result: Promise<{ readonly kind: string; readonly id?: string }>): Promise<string> {
  const tracked = await result;
  if (tracked.kind !== 'tracked' || tracked.id === undefined) throw new Error(`not tracked: ${tracked.kind}`);
  return tracked.id;
}

function trackedPositions(listing: Listing | undefined): readonly number[] | undefined {
  return listing?.entries.filter((entry) => entry.tracked).map((entry) => entry.position);
}

async function detachedJoint(sql: SQL, items: PostgresTrackedItems): Promise<{ alice: string; bob: string; held: HeldData }> {
  const alice = await seedBareUser(sql, 'alice');
  const bob = await seedBareUser(sql, 'bob');
  const held = await seedHeldData(sql, alice, 'first');
  await sql`update accounts set display_name = 'Joint', kind = 'savings' where id = ${held.accountId}`;
  await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${bob}, 'owner')`;
  if ((await items.removeAccount(alice, held.accountId)) !== 'done') throw new Error('not detached');
  return { alice, bob, held };
}

describe.skipIf(!databaseAvailable)('postgres tracked items', () => {
  test('the listing is empty before the first listing and marks the entries the user tracks', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bare = await login(alice, []);
      expect(await items.listing(alice, bare)).toEqual({ listedAt: null, entries: [] });
      const loginId = await login(alice);
      await trackedId(items.trackAccount(alice, loginId, { iban: giro, displayName: 'Giro' }));
      await trackedId(items.trackDepot(alice, loginId, { depotNumber: '45', displayName: 'Depot' }));
      const listing = await items.listing(alice, loginId);
      expect(listing?.listedAt).toEqual(listedAt);
      expect(listing?.entries).toEqual([
        {
          position: 1,
          entryKind: 'account',
          iban: giro,
          depotNumber: null,
          currency: 'EUR',
          bankKind: 'checking',
          supported: true,
          tracked: true,
        },
        {
          position: 2,
          entryKind: 'account',
          iban: savings,
          depotNumber: null,
          currency: 'EUR',
          bankKind: 'savings',
          supported: true,
          tracked: false,
        },
        {
          position: 3,
          entryKind: 'account',
          iban: 'DE03500105170000000044',
          depotNumber: null,
          currency: 'EUR',
          bankKind: null,
          supported: true,
          tracked: false,
        },
        {
          position: 4,
          entryKind: 'account',
          iban: 'DE43500105170000000041',
          depotNumber: null,
          currency: 'EUR',
          bankKind: 'checking',
          supported: false,
          tracked: false,
        },
        {
          position: 5,
          entryKind: 'account',
          iban: 'DE73500105170000000046',
          depotNumber: null,
          currency: null,
          bankKind: 'checking',
          supported: true,
          tracked: false,
        },
        {
          position: 6,
          entryKind: 'depot',
          iban: null,
          depotNumber: '0000000045',
          currency: 'EUR',
          bankKind: 'depot',
          supported: true,
          tracked: true,
        },
        {
          position: 7,
          entryKind: 'depot',
          iban: null,
          depotNumber: '0000000047',
          currency: 'EUR',
          bankKind: 'depot',
          supported: false,
          tracked: false,
        },
      ]);
      const bob = await seedBareUser(sql, 'bob');
      expect(await items.listing(bob, loginId)).toBeUndefined();
      expect(await items.listing(alice, missing)).toBeUndefined();
    });
  });

  test('tracking an account inserts it under a new key with the login bank code and the listed currency and makes the user its owner', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(alice);
      const id = await trackedId(items.trackAccount(alice, loginId, { iban: giro, displayName: 'Giro' }));
      const kinded = await trackedId(items.trackAccount(alice, loginId, { iban: savings, displayName: 'Savings', kind: 'checking' }));
      const chosen = await trackedId(
        items.trackAccount(alice, loginId, { iban: 'DE03500105170000000044', displayName: 'Card', kind: 'creditCard' }),
      );
      const rows: Record<string, unknown>[] = await sql`
        select a.id, a.account_key, a.bank_code, a.iban, a.currency, a.login_id, a.display_name, a.kind, x.user_id, x.role
        from accounts a join account_access x on x.account_id = a.id order by a.created_at, a.id`;
      expect(rows.map((row) => row.id).sort()).toEqual([id, kinded, chosen].sort());
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(byId.get(id)).toEqual({
        id,
        account_key: expect.stringMatching(/^a-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
        bank_code: ing,
        iban: giro,
        currency: 'EUR',
        login_id: loginId,
        display_name: 'Giro',
        kind: 'checking',
        user_id: alice,
        role: 'owner',
      });
      expect(byId.get(kinded)).toMatchObject({ kind: 'checking', display_name: 'Savings' });
      expect(byId.get(chosen)).toMatchObject({ kind: 'creditCard', display_name: 'Card' });
      expect(new Set(rows.map((row) => row.account_key)).size).toBe(3);
    });
  });

  test('tracking a depot inserts it under a new key and finds the listed number with or without leading zeros', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(alice);
      const id = await trackedId(items.trackDepot(alice, loginId, { depotNumber: '45', displayName: 'Depot' }));
      expect(
        await sql`select d.depot_key ~ '^d-[0-9a-f-]{36}$' as keyed, d.bank_code, d.depot_number, d.login_id, d.display_name, x.user_id, x.role
          from depots d join depot_access x on x.depot_id = d.id where d.id = ${id}`,
      ).toEqual([
        {
          keyed: true,
          bank_code: ing,
          depot_number: '0000000045',
          login_id: loginId,
          display_name: 'Depot',
          user_id: alice,
          role: 'owner',
        },
      ]);
    });
  });

  test('tracking refuses entries outside the listing, of the other kind, unsupported or without currency, and an account without a kind', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(alice);
      const attempts = [
        items.trackAccount(alice, loginId, { iban: 'DE89370400440532013000', displayName: 'x' }),
        items.trackAccount(alice, loginId, { iban: '0000000045', displayName: 'x' }),
        items.trackAccount(alice, loginId, { iban: giro.toLowerCase(), displayName: 'x' }),
        items.trackDepot(alice, loginId, { depotNumber: '0000000042', displayName: 'x' }),
        items.trackDepot(alice, loginId, { depotNumber: giro, displayName: 'x' }),
        items.trackDepot(alice, loginId, { depotNumber: '00000000045', displayName: 'x' }),
        items.trackDepot(alice, loginId, { depotNumber: '', displayName: 'x' }),
        items.trackAccount(alice, loginId, { iban: 'DE43500105170000000041', displayName: 'x', kind: 'checking' }),
        items.trackAccount(alice, loginId, { iban: 'DE73500105170000000046', displayName: 'x', kind: 'checking' }),
        items.trackDepot(alice, loginId, { depotNumber: '47', displayName: 'x' }),
        items.trackAccount(alice, loginId, { iban: 'DE03500105170000000044', displayName: 'x' }),
      ];
      const results: { kind: string }[] = [];
      for (const attempt of attempts) results.push(await attempt);
      expect(results.map((result) => result.kind)).toEqual([
        'notInListing',
        'notInListing',
        'notInListing',
        'notInListing',
        'notInListing',
        'notInListing',
        'notInListing',
        'entryUnsupported',
        'entryUnsupported',
        'entryUnsupported',
        'kindRequired',
      ]);
      expect(await rowCounts(sql)).toEqual(eachTable(0, { bank_logins: 1 }));
    });
  });

  test('a listed depot whose number cannot be padded is unsupported, matched by its raw number', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(alice, [depot('12-AB')]);
      expect(await items.trackDepot(alice, loginId, { depotNumber: '12-AB', displayName: 'x' })).toEqual({ kind: 'entryUnsupported' });
      expect(await items.trackDepot(alice, loginId, { depotNumber: '12', displayName: 'x' })).toEqual({ kind: 'notInListing' });
      expect(await rowCounts(sql)).toEqual(eachTable(0, { bank_logins: 1 }));
    });
  });

  test('tracking answers syncRunning at once while another transaction holds the login row', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(alice);
      await sql.begin(async (tx) => {
        await tx`select id from bank_logins where id = ${loginId} for update`;
        const started = performance.now();
        expect(await items.trackAccount(alice, loginId, { iban: giro, displayName: 'x' })).toEqual({ kind: 'syncRunning' });
        expect(await items.trackDepot(alice, loginId, { depotNumber: '45', displayName: 'x' })).toEqual({ kind: 'syncRunning' });
        expect(performance.now() - started).toBeLessThan(2000);
      });
      await trackedId(items.trackAccount(alice, loginId, { iban: giro, displayName: 'x' }));
      expect(await rowCounts(sql)).toMatchObject({ accounts: 1, account_access: 1 });
    });
  });

  test('tracking answers syncRunning and writes nothing while a sync holds the login lock', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(alice);
      await withHeldLock(sql, `finance-tracker-login:${loginId}`, async () => {
        expect(await items.trackAccount(alice, loginId, { iban: giro, displayName: 'x' })).toEqual({ kind: 'syncRunning' });
        expect(await items.trackDepot(alice, loginId, { depotNumber: '45', displayName: 'x' })).toEqual({ kind: 'syncRunning' });
      });
      expect(await rowCounts(sql)).toEqual(eachTable(0, { bank_logins: 1 }));
    });
  });

  test('deleting the user while tracking holds the login answers syncRunning without a deadlock, and tracking then completes', async () => {
    await withItems(async ({ db, sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(alice);
      let tracking: Promise<TrackResult> | undefined;
      const hooked = withStatementHook(db, async (statement) => {
        if (tracking !== undefined || !isLoginLockFor(statement, loginId)) return;
        tracking = items.trackAccount(alice, loginId, { iban: giro, displayName: 'x' });
        await untilAnotherSessionWaitsOnALock(sql);
      });
      expect(await new PostgresUserAdminStore(hooked).deleteUser(alice)).toBe('syncRunning');
      expect((await tracking)?.kind).toBe('tracked');
      expect(await rowCounts(sql)).toMatchObject({ bank_logins: 1, accounts: 1, account_access: 1 });
      expect(await sql`select count(*)::int as n from users`).toEqual([{ n: 1 }]);
    });
  });

  test('a login of another user or a missing login answers notFound', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const loginId = await login(alice);
      for (const [userId, id] of [
        [bob, loginId],
        [alice, missing],
        [alice, 'not-a-uuid'],
        ['not-a-uuid', loginId],
      ] as const) {
        expect(await items.trackAccount(userId, id, { iban: giro, displayName: 'x' })).toEqual({ kind: 'notFound' });
        expect(await items.trackDepot(userId, id, { depotNumber: '45', displayName: 'x' })).toEqual({ kind: 'notFound' });
      }
      expect(await rowCounts(sql)).toEqual(eachTable(0, { bank_logins: 1 }));
    });
  });

  test('a login holds at most 10 accounts and 10 depots', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const entries = [
        ...Array.from({ length: 11 }, (_, index) => account(numbered(index))),
        ...Array.from({ length: 11 }, (_, index) => depot(String(100 + index))),
      ];
      const loginId = await login(alice, entries);
      for (let index = 0; index < 10; index += 1) {
        await trackedId(items.trackAccount(alice, loginId, { iban: numbered(index), displayName: `a${index}` }));
        await trackedId(items.trackDepot(alice, loginId, { depotNumber: String(100 + index), displayName: `d${index}` }));
      }
      expect(await items.trackAccount(alice, loginId, { iban: numbered(10), displayName: 'x' })).toEqual({ kind: 'trackLimitReached' });
      expect(await items.trackDepot(alice, loginId, { depotNumber: '110', displayName: 'x' })).toEqual({ kind: 'trackLimitReached' });
      expect(await rowCounts(sql)).toMatchObject({ accounts: 10, depots: 10, account_access: 10, depot_access: 10 });
    });
  });

  test('parallel tracking never exceeds the cap', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(
        alice,
        Array.from({ length: 11 }, (_, index) => account(numbered(index))),
      );
      for (let index = 0; index < 9; index += 1)
        await trackedId(items.trackAccount(alice, loginId, { iban: numbered(index), displayName: `a${index}` }));
      const results = await Promise.all([
        items.trackAccount(alice, loginId, { iban: numbered(9), displayName: 'x' }),
        items.trackAccount(alice, loginId, { iban: numbered(10), displayName: 'y' }),
      ]);
      expect(results.map((result) => result.kind).sort()).toEqual(['trackLimitReached', 'tracked']);
      expect(await rowCounts(sql)).toMatchObject({ accounts: 10 });
    });
  });

  test('one user cannot track an IBAN or depot number twice across logins, another user can', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const first = await login(alice);
      const second = await login(alice);
      await trackedId(items.trackAccount(alice, first, { iban: giro, displayName: 'Giro' }));
      await trackedId(items.trackDepot(alice, first, { depotNumber: '0000000045', displayName: 'Depot' }));
      expect(await items.trackAccount(alice, first, { iban: giro, displayName: 'again' })).toEqual({ kind: 'alreadyTracked' });
      expect(await items.trackAccount(alice, second, { iban: giro, displayName: 'again' })).toEqual({ kind: 'alreadyTracked' });
      expect(await items.trackDepot(alice, second, { depotNumber: '45', displayName: 'again' })).toEqual({ kind: 'alreadyTracked' });
      const bobs = await login(bob);
      await trackedId(items.trackAccount(bob, bobs, { iban: giro, displayName: 'Giro' }));
      await trackedId(items.trackDepot(bob, bobs, { depotNumber: '45', displayName: 'Depot' }));
      expect(await rowCounts(sql)).toMatchObject({ accounts: 2, depots: 2 });
    });
  });

  test('a viewer of an IBAN or depot number sees it untracked and tracks their own copy', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const bobs = await login(bob);
      const account = await trackedId(items.trackAccount(bob, bobs, { iban: giro, displayName: 'Giro' }));
      const [shared]: { id: string }[] = await sql`
        insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
        values ('legacy-depot', ${ing}, '45', now(), ${bobs}) returning id`;
      await sql`insert into account_access (account_id, user_id, role) values (${account}, ${alice}, 'viewer')`;
      await sql`insert into depot_access (depot_id, user_id, role) values (${shared?.id ?? ''}, ${alice}, 'viewer')`;
      const loginId = await login(alice);
      expect(trackedPositions(await items.listing(alice, loginId))).toEqual([]);
      const own = await trackedId(items.trackAccount(alice, loginId, { iban: giro, displayName: 'Giro' }));
      const ownDepot = await trackedId(items.trackDepot(alice, loginId, { depotNumber: '0000000045', displayName: 'Depot' }));
      expect(own).not.toBe(account);
      expect(ownDepot).not.toBe(shared?.id);
      expect(trackedPositions(await items.listing(alice, loginId))).toEqual([1, 6]);
      expect(await sql`select login_id from accounts where id = ${account}`).toEqual([{ login_id: bobs }]);
    });
  });

  test("a co-owner's own login lists an attached joint account as tracked and refuses to track it again", async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const alices = await login(alice);
      const joint = await trackedId(items.trackAccount(alice, alices, { iban: giro, displayName: 'Giro' }));
      await sql`insert into account_access (account_id, user_id, role) values (${joint}, ${bob}, 'owner')`;
      const bobs = await login(bob);
      expect(trackedPositions(await items.listing(bob, bobs))).toEqual([1]);
      expect(await items.trackAccount(bob, bobs, { iban: giro, displayName: 'Mine' })).toEqual({ kind: 'alreadyTracked' });
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: joint, login_id: alices }]);
    });
  });

  test('tracking re-attaches a detached joint account with its name, kind, checkpoint and history', async () => {
    await withItems(async ({ sql, items, login }) => {
      const { alice, bob, held } = await detachedJoint(sql, items);
      const state = await sql`select * from sync_state where account_id = ${held.accountId}`;
      const bobs = await login(bob, [account(heldIban)]);
      expect(trackedPositions(await items.listing(bob, bobs))).toEqual([]);
      expect(await items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Other', kind: 'creditCard' })).toEqual({
        kind: 'tracked',
        id: held.accountId,
      });
      expect(await sql`select id, login_id, display_name, kind from accounts`).toEqual([
        { id: held.accountId, login_id: bobs, display_name: 'Joint', kind: 'savings' },
      ]);
      expect(await sql`select * from sync_state where account_id = ${held.accountId}`).toEqual(state);
      expect(await sql`select user_id, role from account_access`).toEqual([{ user_id: bob, role: 'owner' }]);
      expect(await rowCounts(sql)).toMatchObject({ accounts: 1, bookings: 1, sync_runs: 1, account_access: 1 });
      expect(trackedPositions(await items.listing(bob, bobs))).toEqual([1]);
      expect(await items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Again' })).toEqual({ kind: 'alreadyTracked' });
      expect(await items.listing(alice, bobs)).toBeUndefined();
    });
  });

  test('re-attaching after a detach that closed a crashed run leaves the new login without an interrupted journal', async () => {
    await withItems(async ({ db, sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const held = await seedHeldData(sql, alice, 'first');
      await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${bob}, 'owner')`;
      await sql`update bank_logins set run_started_at = now() where id = ${held.loginId}`;
      await sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${held.accountId}, now(), '2026-02-01', '2026-02-28')`;
      expect(await items.removeAccount(alice, held.accountId)).toBe('done');
      const bobs = await login(bob, [account(heldIban)]);
      expect(await trackedId(items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Joint' }))).toBe(held.accountId);
      const rows = new LoginRows(await newKey(), 'unused');
      expect(await db.transaction((tx) => rows.interrupted(tx, bobs))).toBe(false);
      expect(await sql`select count(*)::int as n from sync_runs where finished_at is null`).toEqual([{ n: 0 }]);
    });
  });

  test('a re-attach counts against the per-login account limit', async () => {
    await withItems(async ({ sql, items, login }) => {
      const { bob, held } = await detachedJoint(sql, items);
      const bobs = await login(bob, [...Array.from({ length: 10 }, (_, index) => account(numbered(index))), account(heldIban)]);
      for (let index = 0; index < 10; index += 1)
        await trackedId(items.trackAccount(bob, bobs, { iban: numbered(index), displayName: `a${index}` }));
      expect(await items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Joint' })).toEqual({ kind: 'trackLimitReached' });
      expect(await sql`select login_id from accounts where id = ${held.accountId}`).toEqual([{ login_id: null }]);
    });
  });

  test('a detached account of another bank code is not re-attached', async () => {
    await withItems(async ({ sql, items, login }) => {
      const { bob, held } = await detachedJoint(sql, items);
      await sql`update accounts set bank_code = '12030000' where id = ${held.accountId}`;
      const bobs = await login(bob, [account(heldIban)]);
      const id = await trackedId(items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Fresh' }));
      expect(id).not.toBe(held.accountId);
      expect(await sql`select login_id from accounts where id = ${held.accountId}`).toEqual([{ login_id: null }]);
      expect(await sql`select display_name, login_id from accounts where id = ${id}`).toEqual([{ display_name: 'Fresh', login_id: bobs }]);
    });
  });

  test('of several detached owned accounts with one IBAN the oldest, then the lowest id, is re-attached', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const detached: string[] = [];
      for (const key of ['first', 'second', 'third']) {
        const held = await seedHeldData(sql, alice, key);
        await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${bob}, 'owner')`;
        await sql`update accounts set login_id = null where id = ${held.accountId}`;
        detached.push(held.accountId);
      }
      const [newest = '', ...oldest] = detached;
      await sql`update accounts set created_at = '2026-01-02T00:00:00Z' where id = ${newest}`;
      await sql`update accounts set created_at = '2026-01-01T00:00:00Z' where id in ${sql(oldest)}`;
      const bobs = await login(bob, [account(heldIban)]);
      expect(await trackedId(items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Joint' }))).toBe([...oldest].sort()[0] ?? '');
      expect(await sql`select count(*)::int as n from accounts where login_id is null`).toEqual([{ n: 2 }]);
    });
  });

  test('a re-attach answers syncRunning and changes nothing while the account lock is held', async () => {
    await withItems(async ({ sql, items, login }) => {
      const { bob, held } = await detachedJoint(sql, items);
      const bobs = await login(bob, [account(heldIban)]);
      await withHeldLock(sql, `finance-tracker:${held.accountKey}`, async () => {
        expect(await items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Joint' })).toEqual({ kind: 'syncRunning' });
      });
      expect(await sql`select login_id from accounts`).toEqual([{ login_id: null }]);
    });
  });

  test('re-attach and a second track of the same IBAN admit one', async () => {
    await withItems(async ({ sql, items, login }) => {
      const { bob, held } = await detachedJoint(sql, items);
      const first = await login(bob, [account(heldIban)]);
      const second = await login(bob, [account(heldIban)]);
      const results = await Promise.all([
        items.trackAccount(bob, first, { iban: heldIban, displayName: 'one' }),
        items.trackAccount(bob, second, { iban: heldIban, displayName: 'two' }),
      ]);
      expect(results.map((result) => result.kind).sort()).toEqual(['alreadyTracked', 'tracked']);
      expect(results.find((result) => result.kind === 'tracked')).toEqual({ kind: 'tracked', id: held.accountId });
      const [row]: { login_id: string }[] = await sql`select login_id from accounts`;
      expect([first, second]).toContain(row?.login_id ?? '');
      expect(await rowCounts(sql)).toMatchObject({ accounts: 1 });
    });
  });

  test('parallel tracking of one IBAN on two logins of one user tracks it once', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const first = await login(alice);
      const second = await login(alice);
      const results = await Promise.all([
        items.trackAccount(alice, first, { iban: giro, displayName: 'one' }),
        items.trackAccount(alice, second, { iban: giro, displayName: 'two' }),
        items.trackDepot(alice, first, { depotNumber: '45', displayName: 'one' }),
        items.trackDepot(alice, second, { depotNumber: '0000000045', displayName: 'two' }),
      ]);
      expect(results.map((result) => result.kind).sort()).toEqual(['alreadyTracked', 'alreadyTracked', 'tracked', 'tracked']);
      expect(await rowCounts(sql)).toMatchObject({ accounts: 1, depots: 1 });
    });
  });

  test('updates change the display name and the kind and leave the rest', async () => {
    await withItems(async ({ sql, items, login }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await login(alice);
      const account = await trackedId(items.trackAccount(alice, loginId, { iban: giro, displayName: 'Giro' }));
      const depotId = await trackedId(items.trackDepot(alice, loginId, { depotNumber: '45', displayName: 'Depot' }));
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
    await withItems(async ({ sql, items }) => {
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
    await withItems(async ({ db, sql, items }) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'first');
      const other = await seedHeldData(sql, alice, 'second');
      await new PostgresLoginRuns(db).replaceListing(held.loginId, standardListing, listedAt);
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
      expect(await sql`select count(*)::int as n from bank_login_listing`).toEqual([{ n: standardListing.length }]);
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
    await withItems(async ({ sql, items }) => {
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
    await withItems(async ({ sql, items }) => {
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

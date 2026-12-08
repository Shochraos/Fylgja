import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { ListedEntry } from '../../src/banking/listed-entry';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresLoginRuns } from '../../src/storage/postgres-login-runs';
import { PostgresShares } from '../../src/storage/postgres-shares';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { PostgresTrackedItems, type TrackResult } from '../../src/storage/postgres-tracked-items';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { type HeldData, rowCounts, seedBareUser, seedHeldData } from '../fixtures/held-data';
import { type Holder, oneWhileHeld, outcomeOf, outcomes, raceWhileHeld, waitingForLocks } from '../fixtures/held-transaction-race';
import { withClient } from '../fixtures/postgres-store';
import { beforeSelect } from '../fixtures/select-hook';
import { isLoginLockFor, withStatementHook } from '../fixtures/statement-hook';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const ing = '50010517';
const heldIban = 'DE02500105170000000000';
const early = new Date('2026-01-01T00:00:00.000Z');
const late = new Date('2026-01-02T00:00:00.000Z');

interface Fixture {
  readonly race: RaceDatabase;
  readonly sql: SQL;
  readonly items: PostgresTrackedItems;
  readonly alice: string;
  readonly bob: string;
}

async function withReattach(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => {
        const alice = await seedBareUser(sql, 'alice');
        const bob = await seedBareUser(sql, 'bob');
        await run({ race: { database, db, sql }, sql, items: new PostgresTrackedItems(db), alice, bob });
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

function listed(iban: string): ListedEntry<unknown> {
  return { labels: {}, entryKind: 'account', iban, depotNumber: null, currency: 'EUR', bankKind: 'checking', supported: true };
}

function numbered(index: number): string {
  return `DE00500105170000${String(index).padStart(6, '0')}`;
}

async function ownLogin(
  sql: SQL,
  db: Database,
  userId: string,
  entries: readonly ListedEntry<unknown>[] = [listed(heldIban)],
): Promise<string> {
  const id = crypto.randomUUID();
  await sql`insert into bank_logins (id, login_key, bank_code, updated_at, user_id) values (${id}, ${id}, ${ing}, now(), ${userId})`;
  await new PostgresLoginRuns(db).replaceListing(id, entries, early);
  return id;
}

async function coOwned(sql: SQL, alice: string, bob: string, key: string): Promise<HeldData> {
  const held = await seedHeldData(sql, alice, key);
  await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${bob}, 'owner')`;
  return held;
}

async function detachedCopy(sql: SQL, alice: string, bob: string, key: string): Promise<HeldData> {
  const held = await coOwned(sql, alice, bob, key);
  await sql`update accounts set login_id = null where id = ${held.accountId}`;
  return held;
}

function ownedBy(sql: SQL, userId: string): Promise<{ id: string; login_id: string | null }[]> {
  return sql`
    select a.id, a.login_id from accounts a join account_access x on x.account_id = a.id
    where x.user_id = ${userId} and x.role = 'owner' and a.iban = ${heldIban} order by a.created_at, a.id`;
}

type ShareWrite = (db: Database, owner: string, accountId: string, coOwner: string) => Promise<string>;

const coOwnerShareWrites: readonly (readonly [string, ShareWrite])[] = [
  ['revoke', (db, owner, accountId, coOwner) => new PostgresShares(db).revoke('account', owner, accountId, coOwner)],
  ['demotion', (db, owner, accountId, coOwner) => new PostgresShares(db).change('account', owner, accountId, coOwner, 'viewer')],
];

function reattaching(bob: string, bobs: string) {
  return (db: Database) => new PostgresTrackedItems(db).trackAccount(bob, bobs, { iban: heldIban, displayName: 'Mine' });
}

function ownerless(sql: SQL): Promise<{ id: string }[]> {
  return sql`
    select a.id from accounts a
    where not exists (select 1 from account_access x where x.account_id = a.id and x.role = 'owner')`;
}

interface AccessRow {
  readonly user_id: string;
  readonly role: string;
}

function byUser(rows: readonly AccessRow[]): AccessRow[] {
  return [...rows].sort((a, b) => (a.user_id < b.user_id ? -1 : 1));
}

async function accessOf(sql: SQL, accountId: string): Promise<AccessRow[]> {
  return byUser(await sql`select user_id, role from account_access where account_id = ${accountId}`);
}

function revokingBob(accountId: string, bob: string) {
  return async (holder: Holder) => {
    await holder`select id from accounts where id = ${accountId} for no key update`;
    await holder`delete from account_access where account_id = ${accountId} and user_id = ${bob}`;
  };
}

function isOwnedCopiesRead(statement: string): boolean {
  return statement.includes('"bank_code"') && statement.includes('"created_at"') && statement.includes('"account_access"');
}

function revokingOnRead(db: Database, sql: SQL, bob: string, revokes: ReadonlyMap<number, string>): Database {
  let reads = 0;
  return beforeSelect(db, async (statement) => {
    if (!isOwnedCopiesRead(statement)) return;
    reads += 1;
    const accountId = revokes.get(reads);
    if (accountId !== undefined) await sql`delete from account_access where account_id = ${accountId} and user_id = ${bob}`;
  });
}

async function datedCopies(sql: SQL, alice: string, bob: string, count: number, ascending: boolean): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) ids.push((await detachedCopy(sql, alice, bob, `copy-${index}`)).accountId);
  const ordered = [...ids].sort();
  if (!ascending) ordered.reverse();
  for (const [index, id] of ordered.entries())
    await sql`update accounts set created_at = ${new Date(early.getTime() + index * 86_400_000)} where id = ${id}`;
  return ordered;
}

describe.skipIf(!databaseAvailable)('tracking races', () => {
  test('deleting the user while tracking holds the login answers syncRunning without a deadlock, and tracking then completes', async () => {
    await withReattach(async ({ race, sql, alice }) => {
      const loginId = await ownLogin(sql, race.db, alice);
      const items = new PostgresTrackedItems(race.db);
      let tracking: Promise<TrackResult> | undefined;
      const hooked = withStatementHook(race.db, async (statement) => {
        if (tracking !== undefined || !isLoginLockFor(statement, loginId)) return;
        tracking = items.trackAccount(alice, loginId, { iban: heldIban, displayName: 'x' });
        await waitingForLocks(sql, 1);
      });
      expect(await new PostgresUserAdminStore(hooked).deleteUser(alice)).toBe('syncRunning');
      expect((await tracking)?.kind).toBe('tracked');
      expect(await rowCounts(sql)).toMatchObject({ bank_logins: 1, accounts: 1, account_access: 1 });
      expect(await sql`select count(*)::int as n from users`).toEqual([{ n: 2 }]);
    });
  });

  test('parallel tracking on one login never exceeds the cap', async () => {
    await withReattach(async ({ race, sql, items, alice }) => {
      const loginId = await ownLogin(
        sql,
        race.db,
        alice,
        Array.from({ length: 11 }, (_, index) => listed(numbered(index))),
      );
      for (let index = 0; index < 9; index += 1) {
        const tracked = await items.trackAccount(alice, loginId, { iban: numbered(index), displayName: `a${index}` });
        expect(tracked.kind).toBe('tracked');
      }
      const results = await Promise.all([
        items.trackAccount(alice, loginId, { iban: numbered(9), displayName: 'x' }),
        items.trackAccount(alice, loginId, { iban: numbered(10), displayName: 'y' }),
      ]);
      expect(results.map((result) => result.kind).sort()).toEqual(['trackLimitReached', 'tracked']);
      expect(await rowCounts(sql)).toMatchObject({ accounts: 10 });
    });
  });

  test('parallel tracking of one IBAN or depot number on two logins of one user tracks it once', async () => {
    await withReattach(async ({ race, sql, items, alice }) => {
      const depot: ListedEntry<unknown> = {
        labels: {},
        entryKind: 'depot',
        iban: null,
        depotNumber: '0000000045',
        currency: 'EUR',
        bankKind: 'depot',
        supported: true,
      };
      const entries = [listed(heldIban), depot];
      const first = await ownLogin(sql, race.db, alice, entries);
      const second = await ownLogin(sql, race.db, alice, entries);
      const results = await Promise.all([
        items.trackAccount(alice, first, { iban: heldIban, displayName: 'one' }),
        items.trackAccount(alice, second, { iban: heldIban, displayName: 'two' }),
        items.trackDepot(alice, first, { depotNumber: '45', displayName: 'one' }),
        items.trackDepot(alice, second, { depotNumber: '0000000045', displayName: 'two' }),
      ]);
      expect(results.map((result) => result.kind).sort()).toEqual(['alreadyTracked', 'alreadyTracked', 'tracked', 'tracked']);
      expect(await rowCounts(sql)).toMatchObject({ accounts: 1, depots: 1 });
    });
  });

  test('a re-attach and a second track of the same IBAN on another login admit one', async () => {
    await withReattach(async ({ race, sql, items, alice, bob }) => {
      const held = await detachedCopy(sql, alice, bob, 'first');
      const first = await ownLogin(sql, race.db, bob);
      const second = await ownLogin(sql, race.db, bob);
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
});

describe.skipIf(!databaseAvailable)('re-attach races', () => {
  test('of several detached owned copies the oldest is re-attached even when the newest has the lowest id', async () => {
    await withReattach(async ({ race, sql, items, alice, bob }) => {
      const copies: string[] = [];
      for (const key of ['first', 'second', 'third']) copies.push((await detachedCopy(sql, alice, bob, key)).accountId);
      const [newest = '', tied = '', other = ''] = [...copies].sort();
      await sql`update accounts set created_at = ${late} where id = ${newest}`;
      await sql`update accounts set created_at = ${early} where id in ${sql([tied, other])}`;
      const bobs = await ownLogin(sql, race.db, bob);
      expect(await items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Joint' })).toEqual({ kind: 'tracked', id: tied });
      expect((await ownedBy(sql, bob)).filter((row) => row.login_id !== null)).toEqual([{ id: tied, login_id: bobs }]);
    });
  });

  test('a holder detach committing between any two reads of a track never leaves two owned copies', async () => {
    await withReattach(async ({ race, sql }) => {
      let injectedAt = 0;
      for (let at = 1; injectedAt === at - 1; at += 1) {
        const holder = await seedBareUser(sql, `holder-${at}`);
        const owner = await seedBareUser(sql, `owner-${at}`);
        const held = await coOwned(sql, holder, owner, `held-${at}`);
        const owners = await ownLogin(sql, race.db, owner);
        const hooked = beforeSelect(race.db, async (_, position) => {
          if (position !== at) return;
          const other = openDatabase(race.database);
          try {
            expect(await new PostgresTrackedItemEdits(other).removeAccount(holder, held.accountId)).toBe('done');
            injectedAt = at;
          } finally {
            await closeDatabase(other);
          }
        });
        const result = await new PostgresTrackedItems(hooked).trackAccount(owner, owners, { iban: heldIban, displayName: 'Dup' });
        expect([{ kind: 'alreadyTracked' }, { kind: 'tracked', id: held.accountId }]).toContainEqual(result);
        expect(await ownedBy(sql, owner)).toHaveLength(1);
      }
      expect(injectedAt).toBeGreaterThan(2);
    });
  });

  test('a co-owner re-attaching the copy to their login while the track waits makes the track alreadyTracked', async () => {
    await withReattach(async ({ race, sql, items, alice, bob }) => {
      const carol = await seedBareUser(sql, 'carol');
      const held = await detachedCopy(sql, alice, bob, 'first');
      await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${carol}, 'owner')`;
      const carols = await ownLogin(sql, race.db, carol);
      const bobs = await ownLogin(sql, race.db, bob);
      const result = await oneWhileHeld(
        race,
        (holder) => holder`update accounts set login_id = ${carols} where id = ${held.accountId}`,
        () => items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Mine' }),
      );
      expect(outcomeOf(result)).toEqual({ kind: 'alreadyTracked' });
      expect(await sql`select login_id from accounts`).toEqual([{ login_id: carols }]);
    });
  });

  test('a revoke of the copy while the track waits makes the track insert a fresh copy and leaves the copy detached', async () => {
    await withReattach(async ({ race, sql, items, alice, bob }) => {
      const held = await detachedCopy(sql, alice, bob, 'first');
      const bobs = await ownLogin(sql, race.db, bob);
      const outcome = outcomeOf(
        await oneWhileHeld(race, revokingBob(held.accountId, bob), () =>
          items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Mine' }),
        ),
      );
      if (!('kind' in outcome) || outcome.kind !== 'tracked') throw new Error(`not tracked: ${JSON.stringify(outcome)}`);
      expect(outcome.id).not.toBe(held.accountId);
      expect(await sql`select login_id from accounts where id = ${held.accountId}`).toEqual([{ login_id: null }]);
      expect(await ownedBy(sql, bob)).toEqual([{ id: outcome.id, login_id: bobs }]);
    });
  });

  test('a revoke of the oldest copy while the track waits re-attaches the next detached copy', async () => {
    await withReattach(async ({ race, sql, items, alice, bob }) => {
      const [oldest = '', next = ''] = await datedCopies(sql, alice, bob, 2, true);
      const bobs = await ownLogin(sql, race.db, bob);
      const result = await oneWhileHeld(race, revokingBob(oldest, bob), () =>
        items.trackAccount(bob, bobs, { iban: heldIban, displayName: 'Mine' }),
      );
      expect(outcomeOf(result)).toEqual({ kind: 'tracked', id: next });
      expect(await sql`select id, login_id from accounts order by created_at`).toEqual([
        { id: oldest, login_id: null },
        { id: next, login_id: bobs },
      ]);
    });
  });

  test('a re-run whose next copy sorts below the locked copy answers syncRunning and changes nothing', async () => {
    await withReattach(async ({ race, sql, alice, bob }) => {
      const [first = '', lower = ''] = await datedCopies(sql, alice, bob, 2, false);
      const bobs = await ownLogin(sql, race.db, bob);
      const hooked = revokingOnRead(race.db, sql, bob, new Map([[2, first]]));
      expect(await new PostgresTrackedItems(hooked).trackAccount(bob, bobs, { iban: heldIban, displayName: 'Mine' })).toEqual({
        kind: 'syncRunning',
      });
      expect(lower < first).toBe(true);
      expect(await sql`select count(*)::int as n from accounts where login_id is not null`).toEqual([{ n: 0 }]);
      expect(await ownedBy(sql, bob)).toEqual([{ id: lower, login_id: null }]);
    });
  });

  test('a re-attach whose candidates fail every re-check answers syncRunning and changes nothing', async () => {
    await withReattach(async ({ race, sql, alice, bob }) => {
      const [first = '', second = '', third = ''] = await datedCopies(sql, alice, bob, 3, true);
      const bobs = await ownLogin(sql, race.db, bob);
      const hooked = revokingOnRead(
        race.db,
        sql,
        bob,
        new Map([
          [2, first],
          [3, second],
        ]),
      );
      expect(await new PostgresTrackedItems(hooked).trackAccount(bob, bobs, { iban: heldIban, displayName: 'Mine' })).toEqual({
        kind: 'syncRunning',
      });
      expect(await sql`select count(*)::int as n from accounts where login_id is not null`).toEqual([{ n: 0 }]);
      expect(await ownedBy(sql, bob)).toEqual([{ id: third, login_id: null }]);
    });
  });

  test.each(coOwnerShareWrites)("a %s of the co-owner waiting for the co-owner's re-attach answers holderAccess", async (_, write) => {
    await withReattach(async ({ race, sql, alice, bob }) => {
      const held = await detachedCopy(sql, alice, bob, 'first');
      const bobs = await ownLogin(sql, race.db, bob);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select id from accounts where id = ${held.accountId} for no key update`,
        reattaching(bob, bobs),
        (db) => write(db, alice, held.accountId, bob),
      );
      expect(outcomes(results)).toEqual([{ kind: 'tracked', id: held.accountId }, 'holderAccess']);
      expect(await ownedBy(sql, bob)).toEqual([{ id: held.accountId, login_id: bobs }]);
      expect(await accessOf(sql, held.accountId)).toEqual(
        byUser([
          { user_id: alice, role: 'owner' },
          { user_id: bob, role: 'owner' },
        ]),
      );
    });
  });

  test.each(coOwnerShareWrites)('a re-attach waiting for a %s of the co-owner tracks a fresh copy instead', async (name, write) => {
    await withReattach(async ({ race, sql, alice, bob }) => {
      const held = await detachedCopy(sql, alice, bob, 'first');
      const bobs = await ownLogin(sql, race.db, bob);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from account_access where account_id = ${held.accountId} and user_id = ${bob} for update`,
        (db) => write(db, alice, held.accountId, bob),
        reattaching(bob, bobs),
      );
      const [written, tracked] = outcomes(results);
      expect(written).toBe('done');
      if (typeof tracked !== 'object' || !('kind' in tracked) || tracked.kind !== 'tracked') throw new Error(JSON.stringify(tracked));
      expect(tracked.id).not.toBe(held.accountId);
      expect(await sql`select login_id from accounts where id = ${held.accountId}`).toEqual([{ login_id: null }]);
      expect(await ownedBy(sql, bob)).toEqual([{ id: tracked.id, login_id: bobs }]);
      const kept = name === 'revoke' ? [] : [{ user_id: bob, role: 'viewer' }];
      expect(await accessOf(sql, held.accountId)).toEqual(byUser([{ user_id: alice, role: 'owner' }, ...kept]));
    });
  });

  test("an admin deleting a co-owner while the other co-owner's re-attach holds the copy keeps it attached", async () => {
    await withReattach(async ({ race, sql, alice, bob }) => {
      const held = await detachedCopy(sql, alice, bob, 'first');
      const bobs = await ownLogin(sql, race.db, bob);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select id from accounts where id = ${held.accountId} for no key update`,
        reattaching(bob, bobs),
        (db) => new PostgresUserAdminStore(db).deleteUser(alice),
      );
      expect(outcomes(results)).toEqual([{ kind: 'tracked', id: held.accountId }, 'done']);
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: held.accountId, login_id: bobs }]);
      expect(await accessOf(sql, held.accountId)).toEqual([{ user_id: bob, role: 'owner' }]);
      expect(await ownerless(sql)).toEqual([]);
    });
  });

  test('a re-attach waiting for an admin deleting the other co-owner re-attaches the copy', async () => {
    await withReattach(async ({ race, sql, alice, bob }) => {
      const held = await detachedCopy(sql, alice, bob, 'first');
      const bobs = await ownLogin(sql, race.db, bob);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from account_access where account_id = ${held.accountId} and user_id = ${alice} for update`,
        (db) => new PostgresUserAdminStore(db).deleteUser(alice),
        reattaching(bob, bobs),
      );
      expect(outcomes(results)).toEqual(['done', { kind: 'tracked', id: held.accountId }]);
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: held.accountId, login_id: bobs }]);
      expect(await accessOf(sql, held.accountId)).toEqual([{ user_id: bob, role: 'owner' }]);
      expect(await ownerless(sql)).toEqual([]);
    });
  });
});

import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase, type Transaction } from '../src/storage/database';
import { decideCopy, type OwnedCopy } from '../src/storage/postgres-account-reattach';
import { PostgresLoginRuns } from '../src/storage/postgres-login-runs';
import { PostgresShares } from '../src/storage/postgres-shares';
import { PostgresTrackedItemEdits } from '../src/storage/postgres-tracked-item-edits';
import { PostgresTrackedItems } from '../src/storage/postgres-tracked-items';
import { PostgresUserAdminStore } from '../src/storage/postgres-user-admin';
import { type HeldData, seedBareUser, seedHeldData } from './fixtures/held-data';
import { type Holder, oneWhileHeld, outcomeOf, outcomes, raceWhileHeld } from './fixtures/held-transaction-race';
import { withClient } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';
import type { RaceDatabase } from './fixtures/user-lock-race';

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

function copy(id: string, overrides: Partial<OwnedCopy> = {}): OwnedCopy {
  return { id, loginId: null, bankCode: ing, createdAt: early, ...overrides };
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

async function ownLogin(sql: SQL, db: Database, userId: string): Promise<string> {
  const id = crypto.randomUUID();
  await sql`insert into bank_logins (id, login_key, bank_code, updated_at, user_id) values (${id}, ${id}, ${ing}, now(), ${userId})`;
  await new PostgresLoginRuns(db).replaceListing(
    id,
    [{ labels: {}, entryKind: 'account', iban: heldIban, depotNumber: null, currency: 'EUR', bankKind: 'checking', supported: true }],
    early,
  );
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

function wrapped<T extends object>(target: T, beforeThen: (builder: object) => Promise<void>): T {
  const proxy: T = new Proxy(target, {
    get(inner, property) {
      const value = Reflect.get(inner, property, inner);
      if (property === 'then' && typeof value === 'function')
        return (resolve: unknown, reject: unknown) => beforeThen(inner).then(() => value.call(inner, resolve, reject));
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = value.apply(inner, args);
        if (result === inner) return proxy;
        return result !== null && typeof result === 'object' && !(result instanceof Promise) ? wrapped(result, beforeThen) : result;
      };
    },
  });
  return proxy;
}

function renderedSql(builder: object): string {
  const render = (builder as { toSQL?: () => { sql: string } }).toSQL;
  return typeof render === 'function' ? render.call(builder).sql : '';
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

function beforeSelect(db: Database, inject: (statement: string, position: number) => Promise<void>): Database {
  return new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property !== 'transaction') return typeof value === 'function' ? value.bind(target) : value;
      return (run: (tx: Transaction) => Promise<unknown>, config?: Parameters<Database['transaction']>[1]) =>
        target.transaction((tx) => {
          let selects = 0;
          const hooked = new Proxy(tx, {
            get(inner, name) {
              const member = Reflect.get(inner, name, inner);
              if (name !== 'select') return typeof member === 'function' ? member.bind(inner) : member;
              return (...args: unknown[]) => {
                selects += 1;
                const position = selects;
                return wrapped((member as (...values: unknown[]) => object).apply(inner, args), (builder) =>
                  inject(renderedSql(builder), position),
                );
              };
            },
          });
          return run(hooked);
        }, config);
    },
  });
}

describe('re-attach decision', () => {
  test('any attached owned copy makes the IBAN already tracked, whatever its bank code', () => {
    expect(decideCopy([copy('b'), copy('a', { loginId: 'login', bankCode: '12030000' })], ing)).toEqual({ kind: 'alreadyTracked' });
  });

  test('the oldest detached copy of the login bank code is re-attached, ties broken by the lowest id', () => {
    const copies = [copy('0', { createdAt: late }), copy('2'), copy('1'), copy('00', { bankCode: '12030000', createdAt: new Date(0) })];
    expect(decideCopy(copies, ing)).toEqual({ kind: 'reattach', id: '1' });
  });

  test('no copy or only copies of another bank code means a fresh insert', () => {
    expect(decideCopy([], ing)).toEqual({ kind: 'insert' });
    expect(decideCopy([copy('a', { bankCode: '12030000' })], ing)).toEqual({ kind: 'insert' });
  });
});

describe.skipIf(!databaseAvailable)('postgres account re-attach', () => {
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

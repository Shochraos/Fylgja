import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import type { Database } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';
import * as schema from '../../src/storage/schema';
import { sqlOptions } from '../../src/storage/sql-options';
import type { ApiServer } from '../fixtures/api-server';
import { type Holder, outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { waitsOn } from '../fixtures/lock-waits';
import { type Reader, seedAccount, seedBookings, seedReader } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const readCommitted = { isolationLevel: 'read committed' } as const;
const days = [
  { bookingDate: '2026-01-05', amountMinor: -100n },
  { bookingDate: '2026-01-06', amountMinor: -200n },
  { bookingDate: '2026-01-07', amountMinor: 300n },
];

interface Pair {
  readonly server: ApiServer;
  readonly race: RaceDatabase;
  readonly categories: PostgresCategories;
  readonly alice: Reader;
  readonly bob: Reader;
}

async function created(categories: PostgresCategories, userId: string, name: string): Promise<string> {
  const result = await categories.create(userId, { name, colour: '#1a99bf' });
  if (typeof result === 'string') throw new Error(result);
  return result.id;
}

function assignments(sql: SQL, userId: string): Promise<{ booking_id: string; category_id: string }[]> {
  return sql`select booking_id, category_id from booking_categories where user_id = ${userId} order by booking_id`;
}

async function categoryCount(sql: SQL, userId: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from categories where user_id = ${userId}`;
  return row?.n ?? -1;
}

function holdRow(userId: string, bookingId: string) {
  return (holder: Holder) => holder`select 1 from booking_categories where user_id = ${userId} and booking_id = ${bookingId} for update`;
}

function deleteUser(userId: string) {
  return (db: Database) => db.transaction((tx) => deleteUserWithData(tx, userId), readCommitted);
}

async function renamed(sql: SQL, ids: readonly string[], names: readonly string[]): Promise<void> {
  for (const [index, name] of names.entries()) await sql`update bookings set id = ${name} where id = ${ids[index] ?? ''}`;
}

async function categoryAcrossAccounts({ server, categories, alice }: Pair, tag: string) {
  const { sql } = server;
  const early = await seedBookings(sql, alice.held.accountId, days.slice(0, 2));
  const other = await seedBookings(sql, await seedAccount(sql, alice, `${tag}-second`), days.slice(0, 1));
  const [aa, mm, zz] = [`${tag}-aa`, `${tag}-mm`, `${tag}-zz`];
  await renamed(sql, [...early, ...other], [aa, zz, mm]);
  const food = await created(categories, alice.userId, 'Food');
  const rent = await created(categories, alice.userId, 'Rent');
  for (const id of [zz, mm, aa]) expect(await categories.assign(alice.userId, [id], food)).toBe('done');
  return { food, rent, hold: holdRow(alice.userId, mm), moved: [zz, aa] };
}

async function coOwnedAssignments({ server, categories, alice, bob }: Pair) {
  const { sql } = server;
  const [held = '', existing = '', fresh = ''] = await seedBookings(sql, alice.held.accountId, days);
  await sql`insert into account_access (account_id, user_id, role) values (${alice.held.accountId}, ${bob.userId}, 'owner')`;
  const food = await created(categories, alice.userId, 'Food');
  expect(await categories.assign(bob.userId, [held], await created(categories, bob.userId, 'Food'))).toBe('done');
  expect(await categories.assign(alice.userId, [existing], food)).toBe('done');
  return { held, existing, fresh, food };
}

describe.skipIf(!databaseAvailable)('category locks', () => {
  const shared = sharedServer();

  async function pair(tag: string): Promise<Pair> {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, `${tag}-alice`);
    const bob = await seedReader(server.app, server.sql, `${tag}-bob`);
    const race = { database: server.app.settings.database, db: server.app.db, sql: server.sql };
    return { server, race, categories: new PostgresCategories(server.app.db), alice, bob };
  }

  test('two creates at 99 categories wait on the user row and store exactly one', async () => {
    const fixture = await pair('limit');
    const { server, race, categories, alice } = fixture;
    for (let index = 0; index < 99; index += 1) await created(categories, alice.userId, `Category ${index}`);
    const results = await raceWhileHeld(
      race,
      (holder) => holder`select id from users where id = ${alice.userId} for update`,
      (db) => new PostgresCategories(db).create(alice.userId, { name: 'Left', colour: '#1a99bf' }),
      (db) => new PostgresCategories(db).create(alice.userId, { name: 'Right', colour: '#7eb771' }),
      'commit',
      waitsOn(server.sql, [
        'select users for no key update (transactionid) behind the holder',
        'select users for no key update (tuple) behind a waiter',
      ]),
    );
    const kinds = outcomes(results).map((outcome) => (typeof outcome === 'string' ? outcome : 'id' in outcome ? 'created' : 'rejected'));
    expect(kinds.sort()).toEqual(['categoryLimitReached', 'created']);
    expect(await categoryCount(server.sql, alice.userId)).toBe(101);
  });

  test('an assignment mixing new and existing rows during removeAccount answers notFound', async () => {
    const fixture = await pair('remove');
    const { server, race, alice, bob } = fixture;
    const { held, existing, fresh, food } = await coOwnedAssignments(fixture);
    await server.sql`delete from account_access where account_id = ${alice.held.accountId} and user_id = ${bob.userId}`;
    const results = await raceWhileHeld(
      race,
      holdRow(bob.userId, held),
      (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, alice.held.accountId),
      (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      'commit',
      waitsOn(server.sql, [
        'delete bookings (transactionid) behind the holder',
        'select accounts for key share (transactionid) behind a waiter',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'notFound']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
  });

  test("an assignment mixing new and existing rows during the holder's detach answers notFound and keeps the co-owner's", async () => {
    const fixture = await pair('detach');
    const { server, race, alice, bob } = fixture;
    const { held, existing, fresh, food } = await coOwnedAssignments(fixture);
    const results = await raceWhileHeld(
      race,
      holdRow(alice.userId, existing),
      (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, alice.held.accountId),
      (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      'commit',
      waitsOn(server.sql, [
        'select accounts for key share (transactionid) behind a waiter',
        'select booking_categories for update (transactionid) behind the holder',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'notFound']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
    expect((await assignments(server.sql, bob.userId)).map((row) => row.booking_id)).toEqual([held]);
    expect(await server.sql`select login_id from accounts where id = ${alice.held.accountId}`).toEqual([{ login_id: null }]);
  });

  test('an assignment mixing new and existing rows while the user is deleted answers notFound', async () => {
    const fixture = await pair('userdel');
    const { server, race, alice, bob } = fixture;
    const { held, existing, fresh, food } = await coOwnedAssignments(fixture);
    await server.sql`delete from account_access where account_id = ${alice.held.accountId} and user_id = ${bob.userId}`;
    const results = await raceWhileHeld(
      race,
      holdRow(bob.userId, held),
      deleteUser(alice.userId),
      (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      'commit',
      waitsOn(server.sql, [
        'delete bookings (transactionid) behind the holder',
        'select users for no key update (transactionid) behind a waiter',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'notFound']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
    expect(await categoryCount(server.sql, alice.userId)).toBe(0);
  });

  test('an assignment mixing new and existing rows while the holder is deleted and the account detached answers notFound', async () => {
    const fixture = await pair('holderdel');
    const { server, race, alice, bob } = fixture;
    const { held, existing, fresh, food } = await coOwnedAssignments(fixture);
    const results = await raceWhileHeld(
      race,
      holdRow(alice.userId, existing),
      deleteUser(alice.userId),
      (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      'commit',
      waitsOn(server.sql, [
        'select booking_categories for update (transactionid) behind the holder',
        'select users for no key update (transactionid) behind a waiter',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'notFound']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
    expect((await assignments(server.sql, bob.userId)).map((row) => row.booking_id)).toEqual([held]);
    expect(await server.sql`select login_id from accounts where id = ${alice.held.accountId}`).toEqual([{ login_id: null }]);
  });

  test('an assignment mixing new and existing rows while its category is removed answers notFound', async () => {
    const fixture = await pair('catdel');
    const { server, race, categories, alice } = fixture;
    const [earliest = '', existing = '', fresh = ''] = await seedBookings(server.sql, alice.held.accountId, days);
    const food = await created(categories, alice.userId, 'Food');
    expect(await categories.assign(alice.userId, [earliest], food)).toBe('done');
    expect(await categories.assign(alice.userId, [existing], food)).toBe('done');
    const results = await raceWhileHeld(
      race,
      holdRow(alice.userId, earliest),
      (db) => new PostgresCategories(db).remove(alice.userId, food),
      (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      'commit',
      waitsOn(server.sql, [
        'select booking_categories for update (transactionid) behind the holder',
        'select categories for key share (transactionid) behind a waiter',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'notFound']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
  });

  test('an assignment racing removeAccount waits on the account lock and answers notFound', async () => {
    const fixture = await pair('order');
    const { server, race, categories, alice } = fixture;
    const names = ['order-zz', 'order-aa', 'order-ab'];
    await renamed(server.sql, await seedBookings(server.sql, alice.held.accountId, days), names);
    const food = await created(categories, alice.userId, 'Food');
    const results = await raceWhileHeld(
      race,
      (holder) => holder`select 1 from bookings where id = 'order-zz' for update`,
      (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, alice.held.accountId),
      (db) => new PostgresCategories(db).assign(alice.userId, names, food),
      'commit',
      waitsOn(server.sql, [
        'delete bookings (transactionid) behind the holder',
        'select accounts for key share (transactionid) behind a waiter',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'notFound']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
  });

  test('of two assignments of one user the later waits before it locks the account', async () => {
    const fixture = await pair('twice');
    const { server, race, categories, alice } = fixture;
    const [booking = ''] = await seedBookings(server.sql, alice.held.accountId, days);
    const [food, rent] = [await created(categories, alice.userId, 'Food'), await created(categories, alice.userId, 'Rent')];
    expect(await categories.assign(alice.userId, [booking], food)).toBe('done');
    const results = await raceWhileHeld(
      race,
      holdRow(alice.userId, booking),
      (db) => new PostgresCategories(db).assign(alice.userId, [booking], null),
      (db) => new PostgresCategories(db).assign(alice.userId, [booking], rent),
      'commit',
      waitsOn(server.sql, [
        'select booking_categories for update (transactionid) behind the holder',
        'select users for no key update (transactionid) behind a waiter',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'done']);
    expect(await assignments(server.sql, alice.userId)).toEqual([{ booking_id: booking, category_id: rent }]);
  });

  test('removing a category racing removeAccount over its assigned bookings does not deadlock', async () => {
    const fixture = await pair('catacct');
    const { server, race, alice } = fixture;
    const { food, hold } = await categoryAcrossAccounts(fixture, 'catacct');
    const results = await raceWhileHeld(
      race,
      hold,
      (db) => new PostgresCategories(db).remove(alice.userId, food),
      (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, alice.held.accountId),
      'commit',
      waitsOn(server.sql, [
        'select accounts for update (transactionid) behind a waiter',
        'select booking_categories for update (transactionid) behind the holder',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'done']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
  });

  test('deleting a co-owner racing removeAccount over their assigned bookings does not deadlock', async () => {
    const fixture = await pair('coowner');
    const { server, race, categories, alice, bob } = fixture;
    const names = ['coowner-zz', 'coowner-mm', 'coowner-aa'];
    await renamed(server.sql, await seedBookings(server.sql, bob.held.accountId, days), names);
    await server.sql`insert into account_access (account_id, user_id, role) values (${bob.held.accountId}, ${alice.userId}, 'owner')`;
    const food = await created(categories, alice.userId, 'Food');
    for (const id of [...names].reverse()) expect(await categories.assign(alice.userId, [id], food)).toBe('done');
    const results = await raceWhileHeld(
      race,
      holdRow(alice.userId, 'coowner-mm'),
      deleteUser(alice.userId),
      (db) => new PostgresTrackedItemEdits(db).removeAccount(bob.userId, bob.held.accountId),
      'commit',
      waitsOn(server.sql, [
        'select accounts for update (transactionid) behind a waiter',
        'select booking_categories for update (transactionid) behind the holder',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'done']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
    expect(await categoryCount(server.sql, alice.userId)).toBe(0);
  });

  test('removing a category racing an assignment that moves its rows elsewhere does not deadlock', async () => {
    const fixture = await pair('move');
    const { server, race, alice } = fixture;
    const { food, rent, hold, moved } = await categoryAcrossAccounts(fixture, 'move');
    const results = await raceWhileHeld(
      race,
      hold,
      (db) => new PostgresCategories(db).remove(alice.userId, food),
      (db) => new PostgresCategories(db).assign(alice.userId, moved, rent),
      'commit',
      waitsOn(server.sql, [
        'select booking_categories for update (transactionid) behind a waiter',
        'select booking_categories for update (transactionid) behind the holder',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'done']);
    expect(await assignments(server.sql, alice.userId)).toEqual([...moved].sort().map((id) => ({ booking_id: id, category_id: rent })));
  });

  test('removing a category racing an assignment that clears its rows does not deadlock', async () => {
    const fixture = await pair('clear');
    const { server, race, alice } = fixture;
    const { food, hold, moved } = await categoryAcrossAccounts(fixture, 'clear');
    const results = await raceWhileHeld(
      race,
      hold,
      (db) => new PostgresCategories(db).remove(alice.userId, food),
      (db) => new PostgresCategories(db).assign(alice.userId, moved, null),
      'commit',
      waitsOn(server.sql, [
        'select booking_categories for update (transactionid) behind a waiter',
        'select booking_categories for update (transactionid) behind the holder',
      ]),
    );
    expect(outcomes(results)).toEqual(['done', 'done']);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
  });

  test('removing a category locks its assignments through a subquery and binds no assigned booking ID', async () => {
    const { server, alice } = await pair('binds');
    const ids = await seedBookings(server.sql, alice.held.accountId, days);
    const params: unknown[] = [];
    const client = new Bun.SQL(sqlOptions(server.app.settings.database));
    const logged: Database = drizzle({ client, schema, logger: { logQuery: (_query, values) => params.push(...values) } });
    try {
      const categories = new PostgresCategories(logged);
      const food = await created(categories, alice.userId, 'Food');
      expect(await categories.assign(alice.userId, ids, food)).toBe('done');
      params.length = 0;
      expect(await categories.remove(alice.userId, food)).toBe('done');
    } finally {
      await client.close();
    }
    expect(params.filter((value) => ids.includes(String(value)))).toEqual([]);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
  });
});

import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import { stateDigest } from '../src/banking/state-values';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { PostgresAccountStore } from '../src/storage/postgres-account-store';
import { PostgresCategories } from '../src/storage/postgres-categories';
import { PostgresShares } from '../src/storage/postgres-shares';
import { PostgresTrackedItemEdits } from '../src/storage/postgres-tracked-item-edits';
import { deleteUserWithData } from '../src/storage/postgres-user-deletion';
import * as schema from '../src/storage/schema';
import { sqlOptions } from '../src/storage/sql-options';
import { type ApiServer, withServer } from './fixtures/api-server';
import { bookingId } from './fixtures/booking-id';
import { account, accountKey, committedState, delivery, first, newKey, window } from './fixtures/postgres-store';
import { grantViewer, type Reader, seedAccount, seedBookings, seedReader } from './fixtures/read-api-data';
import { databaseAvailable } from './fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';
const transfer = { name: 'Transfer', colour: 10, builtIn: 'transfer' };
const days = [
  { bookingDate: '2026-01-05', amountMinor: -100n },
  { bookingDate: '2026-01-06', amountMinor: -200n },
  { bookingDate: '2026-01-07', amountMinor: 300n },
];

interface Fixture {
  readonly server: ApiServer;
  readonly sql: SQL;
  readonly categories: PostgresCategories;
  readonly alice: Reader;
  readonly bob: Reader;
}

function withCategories(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  return withServer(async (server) => {
    const alice = await seedReader(server.app, server.sql, 'alice');
    const bob = await seedReader(server.app, server.sql, 'bob');
    await run({ server, sql: server.sql, categories: new PostgresCategories(server.app.db), alice, bob });
  });
}

async function created(categories: PostgresCategories, userId: string, name: string, colour = 1): Promise<string> {
  const result = await categories.create(userId, { name, colour });
  if (typeof result === 'string') throw new Error(result);
  return result.id;
}

function shape(records: readonly { name: string; colour: number; builtIn: string | null }[]) {
  return records.map(({ name, colour, builtIn }) => ({ name, colour, builtIn }));
}

async function assignments(sql: SQL, userId: string): Promise<{ booking_id: string; category_id: string }[]> {
  return sql`select booking_id, category_id from booking_categories where user_id = ${userId} order by booking_id`;
}

function rowsFor(ids: readonly string[], categoryId: string) {
  return [...ids].sort().map((id) => ({ booking_id: id, category_id: categoryId }));
}

async function categoryCount(sql: SQL, userId: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from categories where user_id = ${userId}`;
  return row?.n ?? -1;
}

async function waitingForLocks(sql: SQL, expected: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [row]: { n: number }[] = await sql`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= expected) return;
    await Bun.sleep(25);
  }
  throw new Error('no operation waited for a lock');
}

type Holder = Awaited<ReturnType<SQL['reserve']>>;

async function racedWhileHeld<Left, Right>(
  { server, sql }: Fixture,
  hold: (holder: Holder) => Promise<unknown>,
  left: (db: Database) => Promise<Left>,
  right: (db: Database) => Promise<Right>,
): Promise<[PromiseSettledResult<Left>, PromiseSettledResult<Right>]> {
  const other = openDatabase(server.app.settings.database);
  const holder = await sql.reserve();
  try {
    await holder`begin`;
    await hold(holder);
    const leftRun = left(server.app.db);
    await waitingForLocks(sql, 1);
    const rightRun = right(other);
    await waitingForLocks(sql, 2);
    await holder`commit`;
    return await Promise.allSettled([leftRun, rightRun]);
  } finally {
    holder.release();
    await closeDatabase(other);
  }
}

function settled<const Left, const Right>(left: Left, right: Right): [PromiseSettledResult<Left>, PromiseSettledResult<Right>] {
  return [
    { status: 'fulfilled', value: left },
    { status: 'fulfilled', value: right },
  ];
}

function holdRow(userId: string, bookingId: string) {
  return (holder: Holder) => holder`select 1 from booking_categories where user_id = ${userId} and booking_id = ${bookingId} for update`;
}

async function categoryAcrossAccounts({ sql, categories, alice }: Fixture) {
  const [early, late] = await seedBookings(sql, alice.held.accountId, days.slice(0, 2));
  const [other] = await seedBookings(sql, await seedAccount(sql, alice, 'alice-second'), days.slice(0, 1));
  for (const [from, to] of [
    [early, 'aa-booking'],
    [late, 'zz-booking'],
    [other, 'mm-booking'],
  ])
    await sql`update bookings set id = ${to ?? ''} where id = ${from ?? ''}`;
  const food = await created(categories, alice.userId, 'Food');
  const rent = await created(categories, alice.userId, 'Rent');
  for (const id of ['zz-booking', 'mm-booking', 'aa-booking']) expect(await categories.assign(alice.userId, [id], food)).toBe('done');
  return { food, rent, hold: holdRow(alice.userId, 'mm-booking'), moved: ['zz-booking', 'aa-booking'] };
}

async function coOwnedAssignments({ sql, categories, alice, bob }: Fixture) {
  const [held, existing, fresh] = await seedBookings(sql, alice.held.accountId, days);
  if (held === undefined || existing === undefined || fresh === undefined) throw new Error('no seed');
  await sql`insert into account_access (account_id, user_id, role) values (${alice.held.accountId}, ${bob.userId}, 'owner')`;
  const food = await created(categories, alice.userId, 'Food');
  expect(await categories.assign(bob.userId, [held], await created(categories, bob.userId, 'Food'))).toBe('done');
  expect(await categories.assign(alice.userId, [existing], food)).toBe('done');
  return { held, existing, fresh, food };
}

describe.skipIf(!databaseAvailable)('PostgresCategories', () => {
  test('a new user lists only Transfer, stored once', async () => {
    await withCategories(async ({ sql, categories, alice }) => {
      expect(shape(await categories.list(alice.userId))).toEqual([transfer]);
      expect(shape(await categories.list(alice.userId))).toEqual([transfer]);
      expect(await categoryCount(sql, alice.userId)).toBe(1);
    });
  });

  test('a non-UUID user lists nothing and writes nothing', async () => {
    await withCategories(async ({ sql, categories }) => {
      expect(await categories.list('not-a-uuid')).toEqual([]);
      expect(await categories.list(missing)).toEqual([]);
      const [row]: { n: number }[] = await sql`select count(*)::int as n from categories`;
      expect(row?.n).toBe(0);
    });
  });

  test('create stores the Transfer row too and list orders built-in first, then by name ignoring case', async () => {
    await withCategories(async ({ categories, alice, bob }) => {
      const banana = await created(categories, alice.userId, 'banana', 2);
      const apple = await created(categories, alice.userId, 'Apple', 3);
      const cherry = await created(categories, alice.userId, 'cherry', 1);
      const listed = await categories.list(alice.userId);
      expect(shape(listed)).toEqual([
        transfer,
        { name: 'Apple', colour: 3, builtIn: null },
        { name: 'banana', colour: 2, builtIn: null },
        { name: 'cherry', colour: 1, builtIn: null },
      ]);
      expect(listed.slice(1).map((record) => record.id)).toEqual([apple, banana, cherry]);
      expect(shape(await categories.list(bob.userId))).toEqual([transfer]);
    });
  });

  test('a name that differs only in case is taken, for the same user only', async () => {
    await withCategories(async ({ categories, alice, bob }) => {
      await created(categories, alice.userId, 'Food');
      expect(await categories.create(alice.userId, { name: 'food', colour: 2 })).toBe('categoryNameTaken');
      expect(await categories.create(bob.userId, { name: 'food', colour: 2 })).toEqual({ id: expect.any(String) });
      expect(shape(await categories.list(alice.userId))).toEqual([transfer, { name: 'Food', colour: 1, builtIn: null }]);
    });
  });

  test('rename to another category name in any case is taken, to its own name in another case is done', async () => {
    await withCategories(async ({ categories, alice }) => {
      const food = await created(categories, alice.userId, 'Food');
      const rent = await created(categories, alice.userId, 'Rent', 4);
      expect(await categories.update(alice.userId, rent, { name: 'FOOD' })).toBe('categoryNameTaken');
      expect(await categories.update(alice.userId, food, { name: 'FOOD' })).toBe('done');
      expect(await categories.update(alice.userId, rent, { colour: 7 })).toBe('done');
      expect(await categories.update(alice.userId, rent, {})).toBe('done');
      expect(shape(await categories.list(alice.userId))).toEqual([
        transfer,
        { name: 'FOOD', colour: 1, builtIn: null },
        { name: 'Rent', colour: 7, builtIn: null },
      ]);
    });
  });

  test('Transfer cannot be changed or removed', async () => {
    await withCategories(async ({ categories, alice }) => {
      const [stored] = await categories.list(alice.userId);
      if (stored === undefined) throw new Error('no Transfer');
      expect(await categories.update(alice.userId, stored.id, { name: 'Moves' })).toBe('categoryBuiltIn');
      expect(await categories.update(alice.userId, stored.id, { colour: 1 })).toBe('categoryBuiltIn');
      expect(await categories.remove(alice.userId, stored.id)).toBe('categoryBuiltIn');
      expect(await categories.list(alice.userId)).toEqual([stored]);
    });
  });

  test("another user's, an unknown or a non-UUID category is notFound", async () => {
    await withCategories(async ({ sql, server, categories, alice, bob }) => {
      const bobs = await created(categories, bob.userId, 'Food');
      const [bobsTransfer] = await categories.list(bob.userId);
      const [booking] = await seedBookings(sql, alice.held.accountId, days.slice(0, 1));
      if (bobsTransfer === undefined || booking === undefined) throw new Error('no seed');
      for (const id of [bobs, bobsTransfer.id, missing, 'not-a-uuid']) {
        expect(await categories.update(alice.userId, id, { name: 'Mine' })).toBe('notFound');
        expect(await categories.remove(alice.userId, id)).toBe('notFound');
        expect(await categories.assign(alice.userId, [booking], id)).toBe('notFound');
      }
      expect(await categories.update('not-a-uuid', bobs, { name: 'Mine' })).toBe('notFound');
      expect(await categories.remove('not-a-uuid', bobs)).toBe('notFound');
      expect(await categories.assign('not-a-uuid', [booking], bobs)).toBe('notFound');
      expect(shape(await categories.list(bob.userId))).toEqual([transfer, { name: 'Food', colour: 1, builtIn: null }]);
      expect(await assignments(server.sql, alice.userId)).toEqual([]);
    });
  });

  test('the 101st category is refused and Transfer does not count', async () => {
    await withCategories(async ({ sql, categories, alice }) => {
      for (let index = 0; index < 100; index += 1) await created(categories, alice.userId, `Category ${index}`);
      expect(await categories.create(alice.userId, { name: 'One more', colour: 1 })).toBe('categoryLimitReached');
      expect(await categoryCount(sql, alice.userId)).toBe(101);
    });
  });

  test('two concurrent creates at 99 categories store exactly one', async () => {
    await withCategories(async ({ server, sql, categories, alice }) => {
      for (let index = 0; index < 99; index += 1) await created(categories, alice.userId, `Category ${index}`);
      const other = openDatabase(server.app.settings.database);
      const holder = await sql.reserve();
      try {
        await holder`begin`;
        await holder`select id from users where id = ${alice.userId} for update`;
        const racing = Promise.all([
          categories.create(alice.userId, { name: 'Left', colour: 1 }),
          new PostgresCategories(other).create(alice.userId, { name: 'Right', colour: 2 }),
        ]);
        await waitingForLocks(sql, 2);
        await holder`commit`;
        const results = await racing;
        expect(results.filter((result) => result === 'categoryLimitReached')).toHaveLength(1);
        expect(results.filter((result) => typeof result === 'object')).toHaveLength(1);
      } finally {
        holder.release();
        await closeDatabase(other);
      }
      expect(await categoryCount(sql, alice.userId)).toBe(101);
    });
  });

  test('assign dedupes, reassign replaces and null removes', async () => {
    await withCategories(async ({ sql, categories, alice }) => {
      const [one, two, three] = await seedBookings(sql, alice.held.accountId, days);
      if (one === undefined || two === undefined || three === undefined) throw new Error('no seed');
      const food = await created(categories, alice.userId, 'Food');
      const rent = await created(categories, alice.userId, 'Rent');
      expect(await categories.assign(alice.userId, [one, two, one], food)).toBe('done');
      expect(await assignments(sql, alice.userId)).toEqual(rowsFor([one, two], food));
      expect(await categories.assign(alice.userId, [two, three], rent)).toBe('done');
      expect(await assignments(sql, alice.userId)).toEqual(
        [...rowsFor([one], food), ...rowsFor([two, three], rent)].sort((a, b) => (a.booking_id < b.booking_id ? -1 : 1)),
      );
      expect(await categories.assign(alice.userId, [one, two], null)).toBe('done');
      expect(await assignments(sql, alice.userId)).toEqual(rowsFor([three], rent));
      const [stored] = await categories.list(alice.userId);
      if (stored === undefined) throw new Error('no Transfer');
      expect(await categories.assign(alice.userId, [three], stored.id)).toBe('done');
      expect(await assignments(sql, alice.userId)).toEqual(rowsFor([three], stored.id));
    });
  });

  test('a booking the user does not own, an unknown booking or a foreign category writes nothing', async () => {
    await withCategories(async ({ sql, categories, alice, bob }) => {
      const [mine] = await seedBookings(sql, alice.held.accountId, days.slice(0, 1));
      const [bobs] = await seedBookings(sql, bob.held.accountId, days.slice(0, 1));
      const viewed = await seedAccount(sql, bob, 'bob-viewed');
      await grantViewer(sql, alice.userId, { accountId: viewed });
      const [viewOnly] = await seedBookings(sql, viewed, days.slice(0, 1));
      if (mine === undefined || bobs === undefined || viewOnly === undefined) throw new Error('no seed');
      const food = await created(categories, alice.userId, 'Food');
      const bobsFood = await created(categories, bob.userId, 'Food');
      for (const other of [bobs, viewOnly, 'unknown-booking'])
        expect(await categories.assign(alice.userId, [mine, other], food)).toBe('notFound');
      expect(await categories.assign(alice.userId, [mine], bobsFood)).toBe('notFound');
      expect(await assignments(sql, alice.userId)).toEqual([]);
      expect(await categories.assign(alice.userId, [mine], food)).toBe('done');
      for (const other of [bobs, viewOnly, 'unknown-booking'])
        expect(await categories.assign(alice.userId, [mine, other], null)).toBe('notFound');
      expect(await assignments(sql, alice.userId)).toEqual(rowsFor([mine], food));
    });
  });

  test('removing a category removes its assignments and keeps the bookings', async () => {
    await withCategories(async ({ sql, categories, alice }) => {
      const ids = await seedBookings(sql, alice.held.accountId, days);
      const food = await created(categories, alice.userId, 'Food');
      const rent = await created(categories, alice.userId, 'Rent');
      expect(await categories.assign(alice.userId, ids.slice(0, 2), food)).toBe('done');
      expect(await categories.assign(alice.userId, ids.slice(2), rent)).toBe('done');
      expect(await categories.remove(alice.userId, food)).toBe('done');
      expect(await categories.remove(alice.userId, food)).toBe('notFound');
      expect(await assignments(sql, alice.userId)).toEqual(rowsFor(ids.slice(2), rent));
      const [row]: { n: number }[] = await sql`select count(*)::int as n from bookings where id in ${sql(ids)}`;
      expect(row?.n).toBe(3);
      expect(shape(await categories.list(alice.userId))).toEqual([transfer, { name: 'Rent', colour: 1, builtIn: null }]);
    });
  });

  test('untracking an account removes the assignments on its bookings', async () => {
    await withCategories(async ({ server, sql, categories, alice }) => {
      const ids = await seedBookings(sql, alice.held.accountId, days);
      const food = await created(categories, alice.userId, 'Food');
      expect(await categories.assign(alice.userId, ids, food)).toBe('done');
      expect(await new PostgresTrackedItemEdits(server.app.db).removeAccount(alice.userId, alice.held.accountId)).toBe('done');
      expect(await assignments(sql, alice.userId)).toEqual([]);
      expect(shape(await categories.list(alice.userId))).toEqual([transfer, { name: 'Food', colour: 1, builtIn: null }]);
    });
  });

  test("deleting a user removes their categories and assignments and keeps a co-owner's", async () => {
    await withCategories(async ({ server, sql, categories, alice, bob }) => {
      const ids = await seedBookings(sql, bob.held.accountId, days);
      await sql`insert into account_access (account_id, user_id, role) values (${bob.held.accountId}, ${alice.userId}, 'owner')`;
      const alicesFood = await created(categories, alice.userId, 'Food');
      const bobsFood = await created(categories, bob.userId, 'Food');
      expect(await categories.assign(alice.userId, ids, alicesFood)).toBe('done');
      expect(await categories.assign(bob.userId, ids, bobsFood)).toBe('done');
      expect(await server.app.db.transaction((tx) => deleteUserWithData(tx, alice.userId), { isolationLevel: 'read committed' })).toBe(
        'done',
      );
      expect(await assignments(sql, alice.userId)).toEqual([]);
      expect(await categoryCount(sql, alice.userId)).toBe(0);
      expect(await assignments(sql, bob.userId)).toEqual(rowsFor(ids, bobsFood));
    });
  });

  test('an assignment survives a sync that rewrites the booking text', async () => {
    await withCategories(async ({ server, sql, categories, alice }) => {
      const store = new PostgresAccountStore(server.app.db, await newKey(), account);
      const commit = (rows: readonly (typeof first)[], added: number) =>
        store.withAccount(accountKey, window, async (tx) => {
          await tx.commit(committedState(rows), delivery(rows, added));
          return 'committed';
        });
      expect(await commit([first], 1)).toBe('committed');
      await sql`
        insert into account_access (account_id, user_id, role)
        select id, ${alice.userId}, 'owner' from accounts where account_key = ${accountKey}`;
      const food = await created(categories, alice.userId, 'Food');
      expect(await categories.assign(alice.userId, [first.id], food)).toBe('done');
      const changed = { ...first, description: 'shop changed', textDigest: stateDigest(['text', 'ref-1', 'shop changed']) };
      expect(await commit([changed], 0)).toBe('committed');
      expect(await sql`select description from bookings where id = ${first.id}`).toEqual([{ description: 'shop changed' }]);
      expect(await assignments(sql, alice.userId)).toEqual(rowsFor([first.id], food));
    });
  });

  test('assigning on an account where the caller was demoted answers notFound', async () => {
    await withCategories(async ({ server, sql, categories, alice, bob }) => {
      const [booking] = await seedBookings(sql, alice.held.accountId, days.slice(0, 1));
      if (booking === undefined) throw new Error('no seed');
      await sql`insert into account_access (account_id, user_id, role) values (${alice.held.accountId}, ${bob.userId}, 'owner')`;
      const food = await created(categories, bob.userId, 'Food');
      expect(await categories.assign(bob.userId, [booking], food)).toBe('done');
      const shares = new PostgresShares(server.app.db);
      expect(await shares.change('account', alice.userId, alice.held.accountId, bob.userId, 'viewer')).toBe('done');
      expect(await assignments(sql, bob.userId)).toEqual([]);
      expect(await categories.assign(bob.userId, [booking], food)).toBe('notFound');
      expect(await categories.assign(bob.userId, [booking], null)).toBe('notFound');
      expect(await assignments(sql, bob.userId)).toEqual([]);
    });
  });

  test('assign with no bookings is notFound', async () => {
    await withCategories(async ({ sql, categories, alice }) => {
      const food = await created(categories, alice.userId, 'Food');
      expect(await categories.assign(alice.userId, [], food)).toBe('notFound');
      expect(await categories.assign(alice.userId, [], null)).toBe('notFound');
      expect(await assignments(sql, alice.userId)).toEqual([]);
    });
  });

  test('assign mixing new and existing rows during removeAccount answers notFound', async () => {
    await withCategories(async (fixture) => {
      const { sql, alice, bob } = fixture;
      const { held, existing, fresh, food } = await coOwnedAssignments(fixture);
      await sql`delete from account_access where account_id = ${alice.held.accountId} and user_id = ${bob.userId}`;
      const results = await racedWhileHeld(
        fixture,
        holdRow(bob.userId, held),
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, alice.held.accountId),
        (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      );
      expect(results).toEqual(settled('done', 'notFound'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
    });
  });

  test("assign mixing new and existing rows during the holder's detach answers notFound and keeps the co-owner's", async () => {
    await withCategories(async (fixture) => {
      const { sql, alice, bob } = fixture;
      const { held, existing, fresh, food } = await coOwnedAssignments(fixture);
      const results = await racedWhileHeld(
        fixture,
        holdRow(alice.userId, existing),
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, alice.held.accountId),
        (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      );
      expect(results).toEqual(settled('done', 'notFound'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
      expect((await assignments(sql, bob.userId)).map((row) => row.booking_id)).toEqual([held]);
      expect(await sql`select login_id from accounts where id = ${alice.held.accountId}`).toEqual([{ login_id: null }]);
    });
  });

  test('assign mixing new and existing rows while the user is deleted answers notFound', async () => {
    await withCategories(async (fixture) => {
      const { sql, alice, bob } = fixture;
      const { held, existing, fresh, food } = await coOwnedAssignments(fixture);
      await sql`delete from account_access where account_id = ${alice.held.accountId} and user_id = ${bob.userId}`;
      const results = await racedWhileHeld(
        fixture,
        holdRow(bob.userId, held),
        (db) => db.transaction((tx) => deleteUserWithData(tx, alice.userId), { isolationLevel: 'read committed' }),
        (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      );
      expect(results).toEqual(settled('done', 'notFound'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
      expect(await categoryCount(sql, alice.userId)).toBe(0);
    });
  });

  test('assign mixing new and existing rows while the holder is deleted and the account detached answers notFound', async () => {
    await withCategories(async (fixture) => {
      const { sql, alice, bob } = fixture;
      const { held, existing, fresh, food } = await coOwnedAssignments(fixture);
      const results = await racedWhileHeld(
        fixture,
        holdRow(alice.userId, existing),
        (db) => db.transaction((tx) => deleteUserWithData(tx, alice.userId), { isolationLevel: 'read committed' }),
        (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      );
      expect(results).toEqual(settled('done', 'notFound'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
      expect((await assignments(sql, bob.userId)).map((row) => row.booking_id)).toEqual([held]);
      expect(await sql`select login_id from accounts where id = ${alice.held.accountId}`).toEqual([{ login_id: null }]);
    });
  });

  test('assign mixing new and existing rows while its category is removed answers notFound', async () => {
    await withCategories(async (fixture) => {
      const { sql, categories, alice } = fixture;
      const [earliest, existing, fresh] = await seedBookings(sql, alice.held.accountId, days);
      if (earliest === undefined || existing === undefined || fresh === undefined) throw new Error('no seed');
      const food = await created(categories, alice.userId, 'Food');
      expect(await categories.assign(alice.userId, [earliest], food)).toBe('done');
      expect(await categories.assign(alice.userId, [existing], food)).toBe('done');
      const results = await racedWhileHeld(
        fixture,
        holdRow(alice.userId, earliest),
        (db) => new PostgresCategories(db).remove(alice.userId, food),
        (db) => new PostgresCategories(db).assign(alice.userId, [existing, fresh], food),
      );
      expect(results).toEqual(settled('done', 'notFound'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
    });
  });
  test('assign racing removeAccount over bookings it locks in the opposite order answers notFound', async () => {
    await withCategories(async (fixture) => {
      const { sql, categories, alice } = fixture;
      const seeded = await seedBookings(sql, alice.held.accountId, days);
      const renamed = ['zz-booking', 'aa-booking', 'ab-booking'];
      for (const [index, id] of renamed.entries()) await sql`update bookings set id = ${id} where id = ${seeded[index] ?? ''}`;
      const food = await created(categories, alice.userId, 'Food');
      const results = await racedWhileHeld(
        fixture,
        (holder) => holder`select 1 from bookings where id = 'zz-booking' for update`,
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, alice.held.accountId),
        (db) => new PostgresCategories(db).assign(alice.userId, renamed, food),
      );
      expect(results).toEqual(settled('done', 'notFound'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
    });
  });
  test('removing a category racing removeAccount over its assigned bookings does not deadlock', async () => {
    await withCategories(async (fixture) => {
      const { sql, alice } = fixture;
      const { food, hold } = await categoryAcrossAccounts(fixture);
      const results = await racedWhileHeld(
        fixture,
        hold,
        (db) => new PostgresCategories(db).remove(alice.userId, food),
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, alice.held.accountId),
      );
      expect(results).toEqual(settled('done', 'done'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
    });
  });

  test('deleting a co-owner racing removeAccount over their assigned bookings does not deadlock', async () => {
    await withCategories(async (fixture) => {
      const { sql, categories, alice, bob } = fixture;
      const seeded = await seedBookings(sql, bob.held.accountId, days);
      const renamed = ['zz-booking', 'mm-booking', 'aa-booking'];
      for (const [index, id] of renamed.entries()) await sql`update bookings set id = ${id} where id = ${bookingId(seeded[index])}`;
      await sql`insert into account_access (account_id, user_id, role) values (${bob.held.accountId}, ${alice.userId}, 'owner')`;
      const food = await created(categories, alice.userId, 'Food');
      for (const id of [...renamed].reverse()) expect(await categories.assign(alice.userId, [id], food)).toBe('done');
      const results = await racedWhileHeld(
        fixture,
        holdRow(alice.userId, 'mm-booking'),
        (db) => db.transaction((tx) => deleteUserWithData(tx, alice.userId), { isolationLevel: 'read committed' }),
        (db) => new PostgresTrackedItemEdits(db).removeAccount(bob.userId, bob.held.accountId),
      );
      expect(results).toEqual(settled('done', 'done'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
      expect(await categoryCount(sql, alice.userId)).toBe(0);
    });
  });

  test('removing a category binds no assigned booking ID in its statements', async () => {
    await withCategories(async ({ server, sql, alice }) => {
      const ids = await seedBookings(sql, alice.held.accountId, days);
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
      expect(await assignments(sql, alice.userId)).toEqual([]);
    });
  });

  test('removing a category racing an assign that moves its rows elsewhere does not deadlock', async () => {
    await withCategories(async (fixture) => {
      const { sql, alice } = fixture;
      const { food, rent, hold, moved } = await categoryAcrossAccounts(fixture);
      const results = await racedWhileHeld(
        fixture,
        hold,
        (db) => new PostgresCategories(db).remove(alice.userId, food),
        (db) => new PostgresCategories(db).assign(alice.userId, moved, rent),
      );
      expect(results).toEqual(settled('done', 'done'));
      expect(await assignments(sql, alice.userId)).toEqual(rowsFor(moved, rent));
    });
  });

  test('removing a category racing an assign that clears its rows does not deadlock', async () => {
    await withCategories(async (fixture) => {
      const { sql, alice } = fixture;
      const { food, hold, moved } = await categoryAcrossAccounts(fixture);
      const results = await racedWhileHeld(
        fixture,
        hold,
        (db) => new PostgresCategories(db).remove(alice.userId, food),
        (db) => new PostgresCategories(db).assign(alice.userId, moved, null),
      );
      expect(results).toEqual(settled('done', 'done'));
      expect(await assignments(sql, alice.userId)).toEqual([]);
    });
  });
});

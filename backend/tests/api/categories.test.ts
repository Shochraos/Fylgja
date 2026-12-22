import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { stateDigest } from '../../src/banking/state-values';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { servedRoutes } from '../fixtures/api-routes';
import type { ApiServer } from '../fixtures/api-server';
import { seedUser } from '../fixtures/auth-users';
import { account, accountKey, committedState, delivery, first, newKey, window } from '../fixtures/postgres-store';
import { grantViewer, type Reader, seedAccount, seedBookings, seedReader, signedIn } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface Category {
  readonly id: string;
  readonly name: string;
  readonly hue: number;
  readonly builtIn: string | null;
}

interface AssignmentRow {
  readonly booking_id: string;
  readonly category_id: string;
}

const missing = '00000000-0000-4000-8000-000000000000';
const days = [
  { bookingDate: '2026-01-05', amountMinor: -100n },
  { bookingDate: '2026-01-06', amountMinor: -200n },
  { bookingDate: '2026-01-07', amountMinor: 300n },
];

async function call(server: ApiServer, method: Method, path: string, cookie?: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = cookie === undefined ? {} : { cookie };
  if (method !== 'GET') {
    headers.origin = server.origin;
    headers['content-type'] = 'application/json';
  }
  return fetch(`${server.base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

async function expectAnswer(response: Response, status: number, reason?: string): Promise<void> {
  const text = await response.text();
  expect(`${response.status} ${text}`).toBe(`${status} ${reason === undefined ? text : `{"error":"${reason}"}`}`);
}

async function listed(server: ApiServer, reader: Reader): Promise<Category[]> {
  const response = await call(server, 'GET', '/api/categories', reader.cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { categories: Category[] }).categories;
}

function shape(categories: readonly Category[]): Omit<Category, 'id'>[] {
  return categories.map(({ name, hue, builtIn }) => ({ name, hue, builtIn }));
}

async function created(server: ApiServer, reader: Reader, name: string, hue = 225): Promise<string> {
  const response = await call(server, 'POST', '/api/categories', reader.cookie, { name, hue });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function transferOf(server: ApiServer, reader: Reader): Promise<string> {
  const [transfer] = await listed(server, reader);
  if (transfer?.builtIn !== 'transfer') throw new Error('no Transfer');
  return transfer.id;
}

function assign(server: ApiServer, reader: Reader, bookings: unknown, categoryId: unknown): Promise<Response> {
  return call(server, 'PUT', '/api/categories/assignments', reader.cookie, { bookings, categoryId });
}

async function categoryOf(server: ApiServer, reader: Reader, accountId: string): Promise<Record<string, string | null>> {
  const response = await call(server, 'GET', `/api/accounts/${accountId}/bookings`, reader.cookie);
  expect(response.status).toBe(200);
  const page = (await response.json()) as { bookings: { id: string; categoryId: string | null }[] };
  return Object.fromEntries(page.bookings.map((booking) => [booking.id, booking.categoryId]));
}

function assignments(sql: SQL, userId: string): Promise<AssignmentRow[]> {
  return sql`select booking_id, category_id from booking_categories where user_id = ${userId} order by booking_id`;
}

function rowsFor(ids: readonly string[], categoryId: string): AssignmentRow[] {
  return [...ids].sort().map((id) => ({ booking_id: id, category_id: categoryId }));
}

function sortedRows(rows: readonly AssignmentRow[]): AssignmentRow[] {
  return [...rows].sort((left, right) => (left.booking_id < right.booking_id ? -1 : 1));
}

async function categoryCount(sql: SQL, userId: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from categories where user_id = ${userId}`;
  return row?.n ?? -1;
}

async function bookingsOf(server: ApiServer, reader: Reader, key: string): Promise<{ account: string; ids: string[] }> {
  const accountId = await seedAccount(server.sql, reader, key);
  return { account: accountId, ids: [...(await seedBookings(server.sql, accountId, days))] };
}

describe.skipIf(!databaseAvailable)('categories', () => {
  const shared = sharedServer();

  test('the category routes need a session', async () => {
    const server = shared();
    const routes = (await servedRoutes()).filter((route) => route.includes('/api/categories'));
    expect([...routes].sort()).toEqual([
      'DELETE /api/categories/:id',
      'GET /api/categories',
      'GET /api/categories/sorting',
      'PATCH /api/categories/:id',
      'PATCH /api/categories/sorting',
      'POST /api/categories',
      'POST /api/categories/sorting/run',
      'PUT /api/categories/assignments',
    ]);
    const requests: [Method, string, unknown][] = [
      ['GET', '/api/categories', undefined],
      ['POST', '/api/categories', { name: 'Food', hue: 225 }],
      ['PATCH', `/api/categories/${missing}`, { name: 'Food' }],
      ['DELETE', `/api/categories/${missing}`, undefined],
      ['PUT', '/api/categories/assignments', { bookings: ['x'], categoryId: null }],
      ['GET', '/api/categories/sorting', undefined],
      ['PATCH', '/api/categories/sorting', { enabled: false }],
      ['POST', '/api/categories/sorting/run', undefined],
    ];
    for (const [method, path, body] of requests)
      await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
  });

  test('a new user lists only Transfer, stored once, and a first create stores Transfer beside the new category', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'new-alice');
    const bob = await seedReader(server.app, server.sql, 'new-bob');
    const transfer = { name: 'Transfer', hue: 110, builtIn: 'transfer' };
    expect(shape(await listed(server, alice))).toEqual([transfer]);
    expect(shape(await listed(server, alice))).toEqual([transfer]);
    expect(await categoryCount(server.sql, alice.userId)).toBe(1);
    await created(server, bob, 'Food', 42);
    expect(
      await server.sql`select name, hue, built_in from categories where user_id = ${bob.userId} order by built_in nulls first`,
    ).toEqual([
      { name: 'Food', hue: 42, built_in: null },
      { name: 'Transfer', hue: 110, built_in: 'transfer' },
    ]);
  });

  test('creates, renames, changes the hue of and deletes a category, listed after Transfer by name ignoring case', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'crud-alice');
    const transfer = await transferOf(server, alice);
    const banana = await created(server, alice, 'banana', 140);
    const apple = await created(server, alice, '  Apple ', 82);
    const cherry = await created(server, alice, 'cherry', 225);
    expect(await listed(server, alice)).toEqual([
      { id: transfer, name: 'Transfer', hue: 110, builtIn: 'transfer' },
      { id: apple, name: 'Apple', hue: 82, builtIn: null },
      { id: banana, name: 'banana', hue: 140, builtIn: null },
      { id: cherry, name: 'cherry', hue: 225, builtIn: null },
    ]);
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${apple}`, alice.cookie, { name: 'Groceries' }), 204);
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${banana}`, alice.cookie, { hue: 10 }), 204);
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${cherry}`, alice.cookie, { name: 'Rent', hue: 290 }), 204);
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${banana}`, alice.cookie, { name: 'BANANA' }), 204);
    expect(await listed(server, alice)).toEqual([
      { id: transfer, name: 'Transfer', hue: 110, builtIn: 'transfer' },
      { id: banana, name: 'BANANA', hue: 10, builtIn: null },
      { id: apple, name: 'Groceries', hue: 82, builtIn: null },
      { id: cherry, name: 'Rent', hue: 290, builtIn: null },
    ]);
    await expectAnswer(await call(server, 'DELETE', `/api/categories/${apple}`, alice.cookie), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/categories/${apple}`, alice.cookie), 404, 'notFound');
    expect((await listed(server, alice)).map((category) => category.id)).toEqual([transfer, banana, cherry]);
  });

  test('a name is a trimmed display label of at most 100 characters, Transfer and Uncategorized are taken in any case, and a hue is a whole number from 0 to 359', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'names-alice');
    const bob = await seedReader(server.app, server.sql, 'names-bob');
    const food = await created(server, alice, 'Food');
    for (const name of ['', '   ', 'x'.repeat(101), 'tab\there', 'bell\u0007', 7, null, undefined])
      await expectAnswer(await call(server, 'POST', '/api/categories', alice.cookie, { name, hue: 225 }), 400, 'categoryNameInvalid');
    for (const name of ['food', 'transfer', 'Transfer', ' TRANSFER ', 'Uncategorized', 'uncategorized', 'UNCATEGORIZED'])
      await expectAnswer(await call(server, 'POST', '/api/categories', alice.cookie, { name, hue: 225 }), 409, 'categoryNameTaken');
    for (const hue of [-1, 360, 1.5, '5', null, undefined])
      await expectAnswer(await call(server, 'POST', '/api/categories', alice.cookie, { name: 'Rent', hue }), 400, 'colourInvalid');
    const longest = await created(server, alice, 'a'.repeat(100), 0);
    const plural = await created(server, alice, 'Transfers', 359);
    const reason = await created(server, alice, 'categoryNameTaken', 110);
    const bobsFood = await created(server, bob, 'food', 140);
    const rent = await created(server, alice, 'Rent');
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { name: 'FOOD' }), 409, 'categoryNameTaken');
    await expectAnswer(
      await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { name: 'transfer' }),
      409,
      'categoryNameTaken',
    );
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { name: '' }), 400, 'categoryNameInvalid');
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { name: null }), 400, 'categoryNameInvalid');
    for (const hue of [-1, 360, 1.5, '5', null])
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { hue }), 400, 'colourInvalid');
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${food}`, alice.cookie, { name: 'Food' }), 204);
    expect((await listed(server, alice)).slice(1)).toEqual([
      { id: longest, name: 'a'.repeat(100), hue: 0, builtIn: null },
      { id: reason, name: 'categoryNameTaken', hue: 110, builtIn: null },
      { id: food, name: 'Food', hue: 225, builtIn: null },
      { id: rent, name: 'Rent', hue: 225, builtIn: null },
      { id: plural, name: 'Transfers', hue: 359, builtIn: null },
    ]);
    expect((await listed(server, bob)).slice(1)).toEqual([{ id: bobsFood, name: 'food', hue: 140, builtIn: null }]);
  });

  test('refuses a body that is not a category, a change of nothing or the old colour key with invalidRequest', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'bodies-alice');
    const food = await created(server, alice, 'Food');
    for (const body of [[], 'Food', { name: 'Rent', hue: 225, extra: true }, { name: 'Rent', colour: 3 }])
      await expectAnswer(await call(server, 'POST', '/api/categories', alice.cookie, body), 400, 'invalidRequest');
    for (const body of [{}, { builtIn: null }, [], { colour: 3 }])
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${food}`, alice.cookie, body), 400, 'invalidRequest');
  });

  test('Transfer cannot be renamed, given another hue or deleted', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'builtin-alice');
    const before = await listed(server, alice);
    const transfer = await transferOf(server, alice);
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${transfer}`, alice.cookie, { name: 'Moves' }), 409, 'categoryBuiltIn');
    await expectAnswer(await call(server, 'PATCH', `/api/categories/${transfer}`, alice.cookie, { hue: 225 }), 409, 'categoryBuiltIn');
    await expectAnswer(await call(server, 'DELETE', `/api/categories/${transfer}`, alice.cookie), 409, 'categoryBuiltIn');
    expect(await listed(server, alice)).toEqual(before);
  });

  test('a user holds at most 100 own categories and Transfer does not count', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'limit-alice');
    for (let index = 0; index < 100; index += 1)
      expect(await server.app.categories.create(alice.userId, { name: `c${index}`, hue: 225 })).toMatchObject({ id: expect.any(String) });
    await expectAnswer(
      await call(server, 'POST', '/api/categories', alice.cookie, { name: 'One more', hue: 225 }),
      409,
      'categoryLimitReached',
    );
    expect(await categoryCount(server.sql, alice.userId)).toBe(101);
  });

  test("another user's, an unknown or a malformed category answers notFound to every change, removal and assignment", async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'foreign-alice');
    const bob = await seedReader(server.app, server.sql, 'foreign-bob');
    const food = await created(server, alice, 'Food');
    const alicesTransfer = await transferOf(server, alice);
    const [bobBooking = ''] = await seedBookings(server.sql, bob.held.accountId, [{ bookingDate: '2026-11-03', amountMinor: -500n }]);
    expect((await listed(server, bob)).map((category) => category.name)).toEqual(['Transfer']);
    for (const id of [food, alicesTransfer, missing, 'not-a-guid']) {
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${id}`, bob.cookie, { name: 'Mine' }), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `/api/categories/${id}`, bob.cookie), 404, 'notFound');
    }
    for (const categoryId of [food, alicesTransfer, missing])
      await expectAnswer(await assign(server, bob, [bobBooking], categoryId), 404, 'notFound');
    expect(shape(await listed(server, alice))).toEqual([
      { name: 'Transfer', hue: 110, builtIn: 'transfer' },
      { name: 'Food', hue: 225, builtIn: null },
    ]);
    expect(await assignments(server.sql, bob.userId)).toEqual([]);
  });

  test('assigns, moves and clears the categories of owned bookings, Transfer included, up to 500 at once', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'assign-alice');
    const { account: accountId, ids } = await bookingsOf(server, alice, 'assign-account');
    const [one = '', two = '', three = ''] = ids;
    const food = await created(server, alice, 'Food');
    const rent = await created(server, alice, 'Rent');
    const transfer = await transferOf(server, alice);
    await expectAnswer(await assign(server, alice, [one, two, one], food), 204);
    expect(await assignments(server.sql, alice.userId)).toEqual(rowsFor([one, two], food));
    await expectAnswer(await assign(server, alice, [two, three], rent.toUpperCase()), 204);
    expect(await assignments(server.sql, alice.userId)).toEqual(sortedRows([...rowsFor([one], food), ...rowsFor([two, three], rent)]));
    expect(await categoryOf(server, alice, accountId)).toEqual({ [one]: food, [two]: rent, [three]: rent });
    await expectAnswer(await assign(server, alice, [one, two], null), 204);
    expect(await assignments(server.sql, alice.userId)).toEqual(rowsFor([three], rent));
    await expectAnswer(await assign(server, alice, [three], transfer), 204);
    expect(await categoryOf(server, alice, accountId)).toEqual({ [one]: null, [two]: null, [three]: transfer });
    await expectAnswer(
      await assign(
        server,
        alice,
        Array.from({ length: 500 }, () => one),
        food,
      ),
      204,
    );
    expect(await assignments(server.sql, alice.userId)).toEqual(sortedRows([...rowsFor([one], food), ...rowsFor([three], transfer)]));
  });

  test('an assignment or a clearing with a booking the user does not own writes nothing and answers notFound', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'owned-alice');
    const bob = await seedReader(server.app, server.sql, 'owned-bob');
    const [mine = ''] = await seedBookings(server.sql, alice.held.accountId, [{ bookingDate: '2026-11-03', amountMinor: -500n }]);
    const [bobs = ''] = await seedBookings(server.sql, bob.held.accountId, [{ bookingDate: '2026-11-03', amountMinor: -900n }]);
    const viewed = await seedAccount(server.sql, bob, 'owned-bob-viewed');
    await grantViewer(server.sql, alice.userId, { accountId: viewed });
    const [viewOnly = ''] = await seedBookings(server.sql, viewed, [{ bookingDate: '2026-11-04', amountMinor: -300n }]);
    const food = await created(server, alice, 'Food');
    const others = [bobs, viewOnly, 'f'.repeat(64), 'unknown-booking'];
    for (const other of others) await expectAnswer(await assign(server, alice, [mine, other], food), 404, 'notFound');
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
    expect(await categoryOf(server, alice, alice.held.accountId)).toMatchObject({ [mine]: null });
    await expectAnswer(await assign(server, alice, [mine], food), 204);
    for (const other of others) await expectAnswer(await assign(server, alice, [mine, other], null), 404, 'notFound');
    expect(await assignments(server.sql, alice.userId)).toEqual(rowsFor([mine], food));
  });

  test('refuses an assignment body outside its limits with invalidRequest', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'limits-alice');
    const [own = ''] = await seedBookings(server.sql, alice.held.accountId, [{ bookingDate: '2026-11-03', amountMinor: -500n }]);
    const food = await created(server, alice, 'Food');
    for (const body of [
      { bookings: Array.from({ length: 501 }, () => own), categoryId: food },
      { bookings: [], categoryId: food },
      { bookings: [own], categoryId: 'food' },
      { bookings: [own] },
      { bookings: own, categoryId: food },
      { bookings: [7], categoryId: food },
      { bookings: [own], categoryId: food, extra: 1 },
    ])
      await expectAnswer(await call(server, 'PUT', '/api/categories/assignments', alice.cookie, body), 400, 'invalidRequest');
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
  });

  test('deleting a category clears its assignments and keeps the bookings and the other assignments', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'remove-alice');
    const { account: accountId, ids } = await bookingsOf(server, alice, 'remove-account');
    const food = await created(server, alice, 'Food');
    const rent = await created(server, alice, 'Rent');
    await expectAnswer(await assign(server, alice, ids.slice(0, 2), food), 204);
    await expectAnswer(await assign(server, alice, ids.slice(2), rent), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/categories/${food}`, alice.cookie), 204);
    expect(await assignments(server.sql, alice.userId)).toEqual(rowsFor(ids.slice(2), rent));
    expect(await categoryOf(server, alice, accountId)).toEqual({ [ids[0] ?? '']: null, [ids[1] ?? '']: null, [ids[2] ?? '']: rent });
    expect(shape(await listed(server, alice))).toEqual([
      { name: 'Transfer', hue: 110, builtIn: 'transfer' },
      { name: 'Rent', hue: 225, builtIn: null },
    ]);
  });

  test('removing an account its user owns alone removes their assignments on it and keeps their categories', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'untrack-alice');
    const ids = await seedBookings(server.sql, alice.held.accountId, days);
    const food = await created(server, alice, 'Food');
    await expectAnswer(await assign(server, alice, ids, food), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/accounts/${alice.held.accountId}`, alice.cookie), 204);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
    expect(shape(await listed(server, alice))).toEqual([
      { name: 'Transfer', hue: 110, builtIn: 'transfer' },
      { name: 'Food', hue: 225, builtIn: null },
    ]);
  });

  test("deleting a user removes their categories and assignments and keeps a co-owner's", async () => {
    const server = shared();
    const root = await seedUser(server.app, 'delete-root', null, true);
    const alice = await seedReader(server.app, server.sql, 'delete-alice');
    const bob = await seedReader(server.app, server.sql, 'delete-bob');
    const ids = await seedBookings(server.sql, bob.held.accountId, days);
    await server.sql`insert into account_access (account_id, user_id, role) values (${bob.held.accountId}, ${alice.userId}, 'owner')`;
    const alicesFood = await created(server, alice, 'Food');
    const bobsFood = await created(server, bob, 'Food');
    await expectAnswer(await assign(server, alice, ids, alicesFood), 204);
    await expectAnswer(await assign(server, bob, ids, bobsFood), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/admin/users/${alice.userId}`, await signedIn(server.app, root.id)), 204);
    expect(await assignments(server.sql, alice.userId)).toEqual([]);
    expect(await categoryCount(server.sql, alice.userId)).toBe(0);
    expect(await assignments(server.sql, bob.userId)).toEqual(rowsFor(ids, bobsFood));
  });

  test('a co-owner demoted to viewer loses their assignments on that account and can no longer assign or clear there', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'demote-alice');
    const bob = await seedReader(server.app, server.sql, 'demote-bob');
    const [booking = ''] = await seedBookings(server.sql, alice.held.accountId, days.slice(0, 1));
    await server.sql`insert into account_access (account_id, user_id, role) values (${alice.held.accountId}, ${bob.userId}, 'owner')`;
    const food = await created(server, bob, 'Food');
    await expectAnswer(await assign(server, bob, [booking], food), 204);
    await expectAnswer(
      await call(server, 'PUT', `/api/accounts/${alice.held.accountId}/shares/${bob.userId}`, alice.cookie, { role: 'viewer' }),
      204,
    );
    expect(await assignments(server.sql, bob.userId)).toEqual([]);
    await expectAnswer(await assign(server, bob, [booking], food), 404, 'notFound');
    await expectAnswer(await assign(server, bob, [booking], null), 404, 'notFound');
    expect(await assignments(server.sql, bob.userId)).toEqual([]);
  });

  test('an assignment survives a sync that rewrites the booking text', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'sync-alice');
    const store = new PostgresAccountStore(server.app.db, await newKey(), account);
    const commit = (rows: readonly (typeof first)[], added: number) =>
      store.withAccount(accountKey, window, async (tx) => {
        await tx.commit(committedState(rows), delivery(rows, added));
        return 'committed';
      });
    expect(await commit([first], 1)).toBe('committed');
    const [synced] = await server.sql`
      insert into account_access (account_id, user_id, role)
      select id, ${alice.userId}, 'owner' from accounts where account_key = ${accountKey} returning account_id`;
    const food = await created(server, alice, 'Food');
    await expectAnswer(await assign(server, alice, [first.id], food), 204);
    const changed = { ...first, description: 'shop changed', textDigest: stateDigest(['text', 'ref-1', 'shop changed']) };
    expect(await commit([changed], 0)).toBe('committed');
    expect(await server.sql`select description from bookings where id = ${first.id}`).toEqual([{ description: 'shop changed' }]);
    expect(await assignments(server.sql, alice.userId)).toEqual(rowsFor([first.id], food));
    expect(await categoryOf(server, alice, (synced as { account_id: string }).account_id)).toEqual({ [first.id]: food });
  });
});

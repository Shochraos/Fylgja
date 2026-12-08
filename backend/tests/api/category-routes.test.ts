import { describe, expect, test } from 'bun:test';
import { maxAssignedBookings, maxCategoriesPerUser } from '../../src/categories/category-rules';
import { createCategoryRoutes } from '../../src/http/category-routes';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, withServer } from '../fixtures/api-server';
import { grantViewer, type Reader, seedBookings, seedReader } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface Category {
  readonly id: string;
  readonly name: string;
  readonly colour: number;
  readonly builtIn: string | null;
}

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

async function created(server: ApiServer, reader: Reader, name: string, colour = 1): Promise<string> {
  const response = await call(server, 'POST', '/api/categories', reader.cookie, { name, colour });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function transferOf(server: ApiServer, reader: Reader): Promise<string> {
  const [transfer] = await listed(server, reader);
  if (transfer?.builtIn !== 'transfer') throw new Error('no Transfer');
  return transfer.id;
}

async function categoryOf(server: ApiServer, reader: Reader, accountId: string): Promise<Record<string, string | null>> {
  const response = await call(server, 'GET', `/api/accounts/${accountId}/bookings`, reader.cookie);
  expect(response.status).toBe(200);
  const page = (await response.json()) as { bookings: { id: string; categoryId: string | null }[] };
  return Object.fromEntries(page.bookings.map((booking) => [booking.id, booking.categoryId]));
}

test('serves the category routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createCategoryRoutes(context))).toEqual(['GET /', 'POST /', 'PUT /assignments', 'PATCH /:id', 'DELETE /:id']);
  });
});

describe.skipIf(!databaseAvailable)('category routes', () => {
  test('every route answers signInRequired without a session', async () => {
    await withServer(async (server) => {
      const requests: [Method, string, unknown][] = [
        ['GET', '/api/categories', undefined],
        ['POST', '/api/categories', { name: 'Food', colour: 1 }],
        ['PATCH', `/api/categories/${missing}`, { name: 'Food' }],
        ['DELETE', `/api/categories/${missing}`, undefined],
        ['PUT', '/api/categories/assignments', { bookings: ['x'], categoryId: null }],
      ];
      for (const [method, path, body] of requests)
        await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
    });
  });

  test('creates, lists, changes and deletes a category, Transfer first and the rest by name', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const transfer = await transferOf(server, alice);
      const rent = await created(server, alice, 'rent', 3);
      const food = await created(server, alice, '  Food ', 2);
      expect(await listed(server, alice)).toEqual([
        { id: transfer, name: 'Transfer', colour: 10, builtIn: 'transfer' },
        { id: food, name: 'Food', colour: 2, builtIn: null },
        { id: rent, name: 'rent', colour: 3, builtIn: null },
      ]);
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${food}`, alice.cookie, { name: 'Groceries' }), 204);
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { colour: 7 }), 204);
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { name: 'Rent', colour: 8 }), 204);
      expect(await listed(server, alice)).toEqual([
        { id: transfer, name: 'Transfer', colour: 10, builtIn: 'transfer' },
        { id: food, name: 'Groceries', colour: 2, builtIn: null },
        { id: rent, name: 'Rent', colour: 8, builtIn: null },
      ]);
      await expectAnswer(await call(server, 'DELETE', `/api/categories/${food}`, alice.cookie), 204);
      expect((await listed(server, alice)).map((category) => category.id)).toEqual([transfer, rent]);
    });
  });

  test('refuses an invalid name, a reserved or taken name and an invalid colour', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const food = await created(server, alice, 'Food');
      for (const name of ['', '   ', 'x'.repeat(101), 'tab\there', 7, null, undefined])
        await expectAnswer(await call(server, 'POST', '/api/categories', alice.cookie, { name, colour: 1 }), 400, 'categoryNameInvalid');
      for (const name of ['food', 'TRANSFER', 'Uncategorized'])
        await expectAnswer(await call(server, 'POST', '/api/categories', alice.cookie, { name, colour: 1 }), 409, 'categoryNameTaken');
      for (const colour of [0, 11, 1.5, '1', null, undefined])
        await expectAnswer(await call(server, 'POST', '/api/categories', alice.cookie, { name: 'Rent', colour }), 400, 'colourInvalid');
      const rent = await created(server, alice, 'Rent');
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { name: 'FOOD' }), 409, 'categoryNameTaken');
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { name: '' }), 400, 'categoryNameInvalid');
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { name: null }), 400, 'categoryNameInvalid');
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${rent}`, alice.cookie, { colour: 11 }), 400, 'colourInvalid');
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${food}`, alice.cookie, { name: 'Food' }), 204);
    });
  });

  test('refuses a body that is not a category or a change of nothing with invalidRequest', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const food = await created(server, alice, 'Food');
      for (const body of [[], 'Food', { name: 'Rent', colour: 1, extra: true }])
        await expectAnswer(await call(server, 'POST', '/api/categories', alice.cookie, body), 400, 'invalidRequest');
      for (const body of [{}, { builtIn: null }, []])
        await expectAnswer(await call(server, 'PATCH', `/api/categories/${food}`, alice.cookie, body), 400, 'invalidRequest');
    });
  });

  test('Transfer cannot be renamed, recoloured or deleted', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const transfer = await transferOf(server, alice);
      await expectAnswer(
        await call(server, 'PATCH', `/api/categories/${transfer}`, alice.cookie, { name: 'Moves' }),
        409,
        'categoryBuiltIn',
      );
      await expectAnswer(await call(server, 'PATCH', `/api/categories/${transfer}`, alice.cookie, { colour: 1 }), 409, 'categoryBuiltIn');
      await expectAnswer(await call(server, 'DELETE', `/api/categories/${transfer}`, alice.cookie), 409, 'categoryBuiltIn');
    });
  });

  test(`a user holds at most ${maxCategoriesPerUser} own categories`, async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      for (let index = 0; index < maxCategoriesPerUser; index += 1)
        expect(await server.app.categories.create(alice.userId, { name: `c${index}`, colour: 1 })).toMatchObject({
          id: expect.any(String),
        });
      await expectAnswer(
        await call(server, 'POST', '/api/categories', alice.cookie, { name: 'One more', colour: 1 }),
        409,
        'categoryLimitReached',
      );
    });
  });

  test('another user cannot see, change, delete or assign with a category', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const food = await created(server, alice, 'Food');
      const [bobBooking] = await seedBookings(server.sql, bob.held.accountId, [{ bookingDate: '2026-11-03', amountMinor: -500n }]);
      expect((await listed(server, bob)).map((category) => category.name)).toEqual(['Transfer']);
      for (const id of [food, missing, 'not-a-guid']) {
        await expectAnswer(await call(server, 'PATCH', `/api/categories/${id}`, bob.cookie, { name: 'Mine' }), 404, 'notFound');
        await expectAnswer(await call(server, 'DELETE', `/api/categories/${id}`, bob.cookie), 404, 'notFound');
      }
      for (const categoryId of [food, missing])
        await expectAnswer(
          await call(server, 'PUT', '/api/categories/assignments', bob.cookie, { bookings: [bobBooking], categoryId }),
          404,
          'notFound',
        );
      expect((await listed(server, alice)).map((category) => category.name)).toEqual(['Transfer', 'Food']);
    });
  });

  test('assigns, moves and removes categories of owned bookings', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const account = alice.held.accountId;
      const [first = '', second = ''] = await seedBookings(server.sql, account, [
        { bookingDate: '2026-11-03', amountMinor: -500n },
        { bookingDate: '2026-11-04', amountMinor: -700n },
      ]);
      const food = await created(server, alice, 'Food');
      const transfer = await transferOf(server, alice);
      const assign = (bookings: unknown, categoryId: unknown) =>
        call(server, 'PUT', '/api/categories/assignments', alice.cookie, { bookings, categoryId });
      await expectAnswer(await assign([first, second, first], food), 204);
      expect(await categoryOf(server, alice, account)).toMatchObject({ [first]: food, [second]: food });
      await expectAnswer(await assign([second], transfer.toUpperCase()), 204);
      expect(await categoryOf(server, alice, account)).toMatchObject({ [first]: food, [second]: transfer });
      await expectAnswer(await assign([first, second], null), 204);
      expect(await categoryOf(server, alice, account)).toMatchObject({ [first]: null, [second]: null });
      await expectAnswer(
        await assign(
          Array.from({ length: maxAssignedBookings }, () => first),
          food,
        ),
        204,
      );
      expect(await categoryOf(server, alice, account)).toMatchObject({ [first]: food, [second]: null });
    });
  });

  test('an assignment with a booking the user does not own writes nothing and answers notFound', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const [own = ''] = await seedBookings(server.sql, alice.held.accountId, [{ bookingDate: '2026-11-03', amountMinor: -500n }]);
      const [viewed = ''] = await seedBookings(server.sql, bob.held.accountId, [{ bookingDate: '2026-11-03', amountMinor: -900n }]);
      await grantViewer(server.sql, alice.userId, { accountId: bob.held.accountId });
      const food = await created(server, alice, 'Food');
      for (const other of [viewed, 'f'.repeat(64)])
        await expectAnswer(
          await call(server, 'PUT', '/api/categories/assignments', alice.cookie, { bookings: [own, other], categoryId: food }),
          404,
          'notFound',
        );
      expect(await categoryOf(server, alice, alice.held.accountId)).toMatchObject({ [own]: null });
    });
  });

  test('refuses an assignment body outside its limits with invalidRequest', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const [own = ''] = await seedBookings(server.sql, alice.held.accountId, [{ bookingDate: '2026-11-03', amountMinor: -500n }]);
      const food = await created(server, alice, 'Food');
      const tooMany = Array.from({ length: maxAssignedBookings + 1 }, () => own);
      for (const body of [
        { bookings: tooMany, categoryId: food },
        { bookings: [], categoryId: food },
        { bookings: [own], categoryId: 'food' },
        { bookings: [own] },
        { bookings: own, categoryId: food },
        { bookings: [7], categoryId: food },
        { bookings: [own], categoryId: food, extra: 1 },
      ])
        await expectAnswer(await call(server, 'PUT', '/api/categories/assignments', alice.cookie, body), 400, 'invalidRequest');
    });
  });
});

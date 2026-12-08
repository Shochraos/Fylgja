import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { createSpendingRoutes } from '../../src/http/spending-routes';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, withServer } from '../fixtures/api-server';
import { bookingId } from '../fixtures/booking-id';
import { body, expectFailure, grantViewer, type Reader, seedAccount, seedBookings, seedReader, seedRun } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

interface Seeded {
  readonly server: ApiServer;
  readonly alice: Reader;
  readonly bob: Reader;
  readonly account: string;
  readonly food: string;
}

async function seedPending(sql: SQL, accountId: string, bookingDate: string, amountMinor: bigint): Promise<void> {
  const runId = await seedRun(sql, accountId);
  await sql`
    insert into pending_bookings (account_id, sync_run_id, position, booking_date, value_date, amount_minor, currency, description)
    values (${accountId}, ${runId}, 1, ${bookingDate}, null, ${amountMinor.toString()}, 'EUR', 'pending')`;
}

function withSpending(run: (seeded: Seeded) => Promise<void>): Promise<void> {
  return withServer(async (server) => {
    const { app, sql } = server;
    const alice = await seedReader(app, sql, 'alice');
    const bob = await seedReader(app, sql, 'bob');
    const account = await seedAccount(sql, alice, 'spending');
    const ids = await seedBookings(sql, account, [
      { bookingDate: '2026-10-03', amountMinor: -9_007_199_254_740_993n },
      { bookingDate: '2026-10-04', amountMinor: 200n },
      { bookingDate: '2026-12-05', amountMinor: -1500n },
      { bookingDate: '2026-12-06', amountMinor: 4000n },
    ]);
    const food = await app.categories.create(alice.userId, { name: 'Food', colour: 1 });
    if (typeof food === 'string') throw new Error(food);
    expect(await app.categories.assign(alice.userId, [bookingId(ids[0]), bookingId(ids[1])], food.id)).toBe('done');
    await seedPending(sql, account, '2026-12-07', -300n);
    await run({ server, alice, bob, account, food: food.id });
  });
}

test('serves the spending routes as GET routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createSpendingRoutes(context))).toEqual(['GET /', 'GET /monthly']);
  });
});

describe.skipIf(!databaseAvailable)('spending routes', () => {
  test('every route answers signInRequired without a session', async () => {
    await withServer(async (server) => {
      for (const path of ['/api/spending?from=2026-01-01&to=2026-01-31', '/api/spending/monthly?from=2026-01&to=2026-02']) {
        const response = await server.get(path);
        expect(`${path} ${response.status} ${await response.text()}`).toBe(`${path} 401 {"error":"signInRequired"}`);
      }
    });
  });

  test('a period answers the spending per category as exact strings', async () => {
    await withSpending(async ({ server, alice, account, food }) => {
      const path = `/api/spending?from=2026-10-01&to=2026-12-31&accounts=${account}`;
      const text = await (await server.get(path, alice.cookie)).text();
      expect(text).toContain('"spentMinor":"9007199254740793"');
      expect(JSON.parse(text)).toEqual({
        totals: [
          { currency: 'EUR', categoryId: food, pending: false, spentMinor: '9007199254740793' },
          { currency: 'EUR', categoryId: null, pending: false, spentMinor: '1500' },
        ],
      });
      expect(await body(server, `${path}&pending=true`, alice)).toEqual({
        totals: [
          { currency: 'EUR', categoryId: food, pending: false, spentMinor: '9007199254740793' },
          { currency: 'EUR', categoryId: null, pending: false, spentMinor: '1500' },
          { currency: 'EUR', categoryId: null, pending: true, spentMinor: '300' },
        ],
      });
      expect(await body(server, '/api/spending?from=2026-12-06&to=2026-12-06', alice)).toEqual({ totals: [] });
    });
  });

  test('monthly answers every month of the range, an empty one with no totals', async () => {
    await withSpending(async ({ server, alice, account, food }) => {
      expect(await body(server, `/api/spending/monthly?from=2026-10&to=2026-12&accounts=${account}&pending=false`, alice)).toEqual({
        months: [
          { month: '2026-10', totals: [{ currency: 'EUR', categoryId: food, pending: false, spentMinor: '9007199254740793' }] },
          { month: '2026-11', totals: [] },
          { month: '2026-12', totals: [{ currency: 'EUR', categoryId: null, pending: false, spentMinor: '1500' }] },
        ],
      });
    });
  });

  test('monthly with pending adds the outgoing pending entries as Uncategorized totals', async () => {
    await withSpending(async ({ server, alice, account, food }) => {
      expect(await body(server, `/api/spending/monthly?from=2026-10&to=2026-12&accounts=${account}&pending=true`, alice)).toEqual({
        months: [
          { month: '2026-10', totals: [{ currency: 'EUR', categoryId: food, pending: false, spentMinor: '9007199254740793' }] },
          { month: '2026-11', totals: [] },
          {
            month: '2026-12',
            totals: [
              { currency: 'EUR', categoryId: null, pending: false, spentMinor: '1500' },
              { currency: 'EUR', categoryId: null, pending: true, spentMinor: '300' },
            ],
          },
        ],
      });
    });
  });

  test('the longest period and the longest month range are accepted', async () => {
    await withSpending(async ({ server, alice }) => {
      expect(await body(server, '/api/spending?from=2026-01-01&to=2027-01-01', alice)).toMatchObject({ totals: expect.any(Array) });
      const monthly = (await body(server, '/api/spending/monthly?from=2025-01&to=2027-12', alice)) as { months: unknown[] };
      expect(monthly.months.length).toBe(36);
    });
  });

  test('refuses invalid query values with invalidRequest', async () => {
    await withSpending(async ({ server, alice, account }) => {
      for (const query of [
        '',
        'from=2026-01-01',
        'to=2026-01-31',
        'from=2026-02-01&to=2026-01-31',
        'from=2026-01-01&to=2027-01-02',
        'from=2026-02-30&to=2026-03-01',
        'from=2026-01&to=2026-02',
        'from=2026-01-01&to=2026-01-31&accounts=',
        'from=2026-01-01&to=2026-01-31&accounts=not-a-guid',
        `from=2026-01-01&to=2026-01-31&accounts=${account},`,
        'from=2026-01-01&to=2026-01-31&pending=yes',
      ])
        await expectFailure(server, `/api/spending?${query}`, alice, 400, 'invalidRequest');
      for (const query of [
        '',
        'from=2026-01',
        'to=2026-02',
        'from=2026-03&to=2026-02',
        'from=2025-01&to=2028-01',
        'from=2026-13&to=2027-01',
        'from=2026-01&to=2026-13',
        'from=2026-1&to=2026-02',
        'from=2026-01-01&to=2026-01-31',
        'from=2026-01&to=2026-02&accounts=',
        'from=2026-01&to=2026-02&pending=1',
      ])
        await expectFailure(server, `/api/spending/monthly?${query}`, alice, 400, 'invalidRequest');
    });
  });

  test("another user's account and a viewed account answer the same notFound as a missing one", async () => {
    await withSpending(async ({ server, alice, bob, account }) => {
      const viewed = await seedAccount(server.sql, bob, 'viewed');
      await grantViewer(server.sql, alice.userId, { accountId: viewed });
      for (const id of [bob.held.accountId, viewed, '00000000-0000-4000-8000-000000000000']) {
        await expectFailure(server, `/api/spending?from=2026-01-01&to=2026-01-31&accounts=${id}`, alice, 404, 'notFound');
        await expectFailure(server, `/api/spending/monthly?from=2026-01&to=2026-02&accounts=${account},${id}`, alice, 404, 'notFound');
      }
    });
  });
});

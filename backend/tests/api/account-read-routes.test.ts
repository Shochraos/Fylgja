import { describe, expect, test } from 'bun:test';
import { createAccountReadRoutes } from '../../src/http/account-read-routes';
import { encodeBookingCursor } from '../../src/read-api/booking-cursor';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { withServer } from '../fixtures/api-server';
import { bookingId } from '../fixtures/booking-id';
import {
  body,
  expectFailure,
  expectOk,
  grantViewer,
  type SeededBooking,
  seedAccount,
  seedBookings,
  seedDepot,
  seedReader,
} from '../fixtures/read-api-data';
import { insertAccess } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

interface BookingPage {
  readonly bookings: { id: string; bookingDate: string }[];
  readonly nextCursor: string | null;
}

function spread(count: number, perDay: number): SeededBooking[] {
  return Array.from({ length: count }, (_, index) => ({
    bookingDate: `2026-0${1 + Math.floor(index / perDay / 28)}-${String(1 + (Math.floor(index / perDay) % 28)).padStart(2, '0')}`,
    amountMinor: BigInt(index),
  }));
}

test('serves the account read routes as GET routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createAccountReadRoutes(context))).toEqual([
      'GET /',
      'GET /:id/bookings',
      'GET /:id/pending',
      'GET /:id/balances',
      'GET /:id/runs',
    ]);
  });
});

describe.skipIf(!databaseAvailable)('account read routes', () => {
  test('lists accounts then depots with name, kind, login, balance, checkpoint, last run and latest statement', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const empty = await seedAccount(server.sql, alice, 'empty');
      await server.sql`update accounts set display_name = 'Daily', kind = 'checking' where id = ${empty}`;
      expect(await body(server, '/api/accounts', alice)).toEqual({
        items: [
          {
            kind: 'account',
            id: alice.held.accountId,
            role: 'owner',
            bankCode: '50010517',
            iban: 'DE02500105170000000000',
            currency: 'EUR',
            displayName: 'account-alice-login',
            accountKind: null,
            loginId: alice.held.loginId,
            synced: true,
            sharedBy: null,
            balance: { amountMinor: '100000', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' },
            through: '2026-01-31',
            lastRun: { startedAt: expect.any(String), finishedAt: expect.any(String), result: 'complete', reason: null },
          },
          {
            kind: 'account',
            id: empty,
            role: 'owner',
            bankCode: '50010517',
            iban: 'DE89370400440532013000',
            currency: 'EUR',
            displayName: 'Daily',
            accountKind: 'checking',
            loginId: alice.held.loginId,
            synced: true,
            sharedBy: null,
            balance: null,
            through: null,
            lastRun: null,
          },
          {
            kind: 'depot',
            id: alice.held.depotId,
            role: 'owner',
            bankCode: '50010517',
            depotNumber: '0000000045',
            displayName: 'depot-alice-login',
            loginId: alice.held.loginId,
            synced: true,
            sharedBy: null,
            latest: {
              statementDate: '2026-01-31',
              observedAt: expect.any(String),
              total: { amountMinor: '500000', currency: 'EUR' },
              holdingCount: 1,
            },
          },
        ],
      });
    });
  });

  test('an account without data answers null and empty lists, never zero', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const empty = await seedAccount(server.sql, alice, 'empty');
      expect(await body(server, `/api/accounts/${empty}/bookings`, alice)).toEqual({ bookings: [], nextCursor: null });
      expect(await body(server, `/api/accounts/${empty}/pending`, alice)).toEqual({ pending: [] });
      expect(await body(server, `/api/accounts/${empty}/balances`, alice)).toEqual({ balances: [] });
      expect(await body(server, `/api/accounts/${empty}/runs`, alice)).toEqual({ runs: [] });
    });
  });

  test('booking amounts beyond 2^53 and negative amounts come back as exact strings', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const account = await seedAccount(server.sql, alice, 'big');
      const [big, negative] = await seedBookings(server.sql, account, [
        { bookingDate: '2026-01-02', amountMinor: 9_007_199_254_740_993n },
        { bookingDate: '2026-01-01', amountMinor: -1n },
      ]);
      const response = await server.get(`/api/accounts/${account}/bookings`, alice.cookie);
      const text = await response.text();
      expect(text).toContain('"amountMinor":"9007199254740993"');
      expect(text).toContain('"amountMinor":"-1"');
      expect(JSON.parse(text)).toEqual({
        bookings: [
          {
            id: big,
            bookingDate: '2026-01-02',
            valueDate: '2026-01-02',
            amountMinor: '9007199254740993',
            currency: 'EUR',
            description: 'text 0',
            bankReference: null,
            categoryId: null,
          },
          {
            id: negative,
            bookingDate: '2026-01-01',
            valueDate: '2026-01-01',
            amountMinor: '-1',
            currency: 'EUR',
            description: 'text 1',
            bankReference: null,
            categoryId: null,
          },
        ],
        nextCursor: null,
      });
    });
  });

  test('pages 250 bookings in three pages without duplicates or gaps and orders same-date ties by id', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const account = await seedAccount(server.sql, alice, 'paged');
      const seeded = spread(250, 7);
      const ids = await seedBookings(server.sql, account, seeded);
      const expected = ids
        .map((id, index) => ({ id, bookingDate: seeded[index]?.bookingDate ?? '' }))
        .sort((a, b) => (a.bookingDate === b.bookingDate ? b.id.localeCompare(a.id) : b.bookingDate.localeCompare(a.bookingDate)))
        .map((row) => row.id);
      const pages: BookingPage[] = [];
      let cursor: string | null = '';
      while (cursor !== null) {
        const query: string = cursor === '' ? 'limit=100' : `limit=100&cursor=${cursor}`;
        const page = (await body(server, `/api/accounts/${account}/bookings?${query}`, alice)) as BookingPage;
        pages.push(page);
        cursor = page.nextCursor;
      }
      expect(pages.map((page) => page.bookings.length)).toEqual([100, 100, 50]);
      const received = pages.flatMap((page) => page.bookings.map((row) => row.id));
      expect(new Set(received).size).toBe(250);
      expect(received).toEqual(expected);
      const defaulted = (await body(server, `/api/accounts/${account}/bookings`, alice)) as BookingPage;
      expect(defaulted.bookings).toHaveLength(100);
      const all = (await body(server, `/api/accounts/${account}/bookings?limit=500`, alice)) as BookingPage;
      expect(all).toMatchObject({ nextCursor: null });
      expect(all.bookings).toHaveLength(250);
    });
  });

  test('filters bookings by booking date', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const account = await seedAccount(server.sql, alice, 'ranged');
      await seedBookings(server.sql, account, spread(10, 1));
      const page = (await body(server, `/api/accounts/${account}/bookings?from=2026-01-03&to=2026-01-05`, alice)) as BookingPage;
      expect(page.bookings.map((row) => row.bookingDate)).toEqual(['2026-01-05', '2026-01-04', '2026-01-03']);
    });
  });

  test('refuses invalid dates, limits and cursors with 400 invalidRequest', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const path = `/api/accounts/${alice.held.accountId}`;
      const injected = Buffer.from(JSON.stringify({ d: '2026-01-01', i: "x' or '1'='1" })).toString('base64url');
      const valid = encodeBookingCursor({ bookingDate: '2026-01-31', id: 'f'.repeat(64) });
      for (const query of [
        'from=2026-02-01&to=2026-01-01',
        'from=2026-13-01',
        'to=soon',
        'limit=0',
        'limit=501',
        'limit=ten',
        `cursor=${injected}`,
        `cursor=${valid.slice(1)}`,
        'cursor=',
        'cursor=%27',
      ]) {
        await expectFailure(server, `${path}/bookings?${query}`, alice, 400, 'invalidRequest');
      }
      expect((await body(server, `${path}/bookings?cursor=${valid}`, alice)) as BookingPage).toMatchObject({ nextCursor: null });
      await expectFailure(server, `${path}/balances?from=2026-02-01&to=2026-01-01`, alice, 400, 'invalidRequest');
      await expectFailure(server, `${path}/runs?limit=101`, alice, 400, 'invalidRequest');
      await expectFailure(server, `${path}/runs?limit=0`, alice, 400, 'invalidRequest');
    });
  });

  test('a repeated query key counts with its first value', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const path = `/api/accounts/${alice.held.accountId}`;
      expect(await body(server, `${path}/runs?limit=1&limit=0`, alice)).toMatchObject({ runs: [{ result: 'complete' }] });
      await expectFailure(server, `${path}/runs?limit=0&limit=1`, alice, 400, 'invalidRequest');
      expect(await body(server, `${path}/balances?to=2026-01-30&to=2026-02-01`, alice)).toEqual({ balances: [] });
    });
  });

  test('checks access before the query, so a foreign account with a bad query still answers 404', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      for (const route of ['bookings?limit=0', 'balances?from=x', 'runs?limit=0']) {
        await expectFailure(server, `/api/accounts/${bob.held.accountId}/${route}`, alice, 404, 'notFound');
      }
      await expectFailure(server, `/api/depots/${bob.held.depotId}/statements?limit=0`, alice, 404, 'notFound');
    });
  });

  test('returns pending entries, balances and runs in their public shapes', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const path = `/api/accounts/${alice.held.accountId}`;
      expect(await body(server, `${path}/pending`, alice)).toEqual({
        pending: [
          {
            position: 1,
            bookingDate: '2026-01-30',
            valueDate: null,
            amountMinor: '-500',
            currency: 'EUR',
            description: 'pending',
            bankReference: null,
          },
        ],
      });
      const balance = { amountMinor: '100000', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' };
      expect(await body(server, `${path}/balances`, alice)).toEqual({ balances: [balance] });
      expect(await body(server, `${path}/balances?from=2026-01-31&to=2026-01-31`, alice)).toEqual({ balances: [balance] });
      expect(await body(server, `${path}/balances?to=2026-01-30`, alice)).toEqual({ balances: [] });
      expect(await body(server, `${path}/runs`, alice)).toEqual({
        runs: [
          {
            startedAt: expect.any(String),
            finishedAt: expect.any(String),
            windowFrom: '2026-01-01',
            windowTo: '2026-01-31',
            result: 'complete',
            reason: null,
            added: 1,
          },
        ],
      });
    });
  });

  test('a viewer reads an account and a depot like an owner', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      await seedDepot(server.sql, alice, 'unused');
      await server.sql`update account_access set role = 'viewer' where account_id = ${alice.held.accountId}`;
      await server.sql`update depot_access set role = 'viewer' where depot_id = ${alice.held.depotId}`;
      const listed = (await body(server, '/api/accounts', alice)) as { items: { id: string; role: string }[] };
      expect(listed.items.filter((item) => item.role === 'viewer').map((item) => item.id)).toEqual([
        alice.held.accountId,
        alice.held.depotId,
      ]);
      expect(await body(server, `/api/accounts/${alice.held.accountId}/bookings`, alice)).toMatchObject({ nextCursor: null });
      expect(await body(server, `/api/depots/${alice.held.depotId}/latest`, alice)).toMatchObject({ statement: { holdingCount: 1 } });
    });
  });

  test("a co-owner and a viewer never see the holder's login ID, and a detached account is not synced", async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const detached = await seedAccount(server.sql, alice, 'detached');
      await server.sql`update accounts set login_id = null where id = ${detached}`;
      await insertAccess(server.sql, 'account', alice.held.accountId, bob.userId, 'owner', alice.userId);
      await insertAccess(server.sql, 'account', detached, bob.userId, 'owner', alice.userId);
      await insertAccess(server.sql, 'depot', alice.held.depotId, bob.userId, 'viewer', alice.userId);
      const text = await expectOk(server, '/api/accounts', bob);
      expect(text).not.toContain(alice.held.loginId);
      const items = (JSON.parse(text) as { items: { id: string; loginId: string | null; synced: boolean; sharedBy: unknown }[] }).items;
      const granter = { username: 'alice', displayName: 'alice' };
      expect(items.map(({ id, loginId, synced, sharedBy }) => ({ id, loginId, synced, sharedBy }))).toEqual([
        { id: alice.held.accountId, loginId: null, synced: true, sharedBy: granter },
        { id: bob.held.accountId, loginId: bob.held.loginId, synced: true, sharedBy: null },
        { id: detached, loginId: null, synced: false, sharedBy: granter },
        { id: alice.held.depotId, loginId: null, synced: true, sharedBy: granter },
        { id: bob.held.depotId, loginId: bob.held.loginId, synced: true, sharedBy: null },
      ]);
    });
  });

  test('the bookings page shows your own category to an owner and null to a viewer', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const carol = await seedReader(server.app, server.sql, 'carol');
      const account = await seedAccount(server.sql, alice, 'joint');
      const [food, rent] = await seedBookings(server.sql, account, [
        { bookingDate: '2026-11-04', amountMinor: -500n },
        { bookingDate: '2026-11-03', amountMinor: -900n },
      ]);
      await server.sql`insert into account_access (account_id, user_id, role) values (${account}, ${bob.userId}, 'owner')`;
      await grantViewer(server.sql, carol.userId, { accountId: account });
      const aliceFood = await server.app.categories.create(alice.userId, { name: 'Food', colour: 1 });
      const bobRent = await server.app.categories.create(bob.userId, { name: 'Rent', colour: 2 });
      if (typeof aliceFood === 'string' || typeof bobRent === 'string') throw new Error('not created');
      expect(await server.app.categories.assign(alice.userId, [bookingId(food)], aliceFood.id)).toBe('done');
      expect(await server.app.categories.assign(bob.userId, [bookingId(rent)], bobRent.id)).toBe('done');
      const categories = async (reader: typeof alice) =>
        ((await body(server, `/api/accounts/${account}/bookings`, reader)) as { bookings: { categoryId: string | null }[] }).bookings.map(
          (booking) => booking.categoryId,
        );
      expect(await categories(alice)).toEqual([aliceFood.id, null]);
      expect(await categories(bob)).toEqual([null, bobRent.id]);
      expect(await categories(carol)).toEqual([null, null]);
    });
  });

  test('the bookings page shows null to a demoted viewer who still holds an assignment', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const [booking] = await seedBookings(server.sql, bob.held.accountId, [{ bookingDate: '2026-11-04', amountMinor: -500n }]);
      await server.sql`insert into account_access (account_id, user_id, role) values (${bob.held.accountId}, ${alice.userId}, 'owner')`;
      const food = await server.app.categories.create(alice.userId, { name: 'Food', colour: 1 });
      if (typeof food === 'string') throw new Error('not created');
      expect(await server.app.categories.assign(alice.userId, [bookingId(booking)], food.id)).toBe('done');
      await server.sql`update account_access set role = 'viewer' where account_id = ${bob.held.accountId} and user_id = ${alice.userId}`;
      const page = (await body(server, `/api/accounts/${bob.held.accountId}/bookings`, alice)) as {
        bookings: { id: string; categoryId: string | null }[];
      };
      expect(page.bookings.find((entry) => entry.id === booking)).toMatchObject({ categoryId: null });
      expect(page.bookings.filter((entry) => entry.categoryId !== null)).toEqual([]);
    });
  });
});

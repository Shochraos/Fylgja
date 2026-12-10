import { describe, expect, test } from 'bun:test';
import type { ShareKind } from '../../src/access/share-rules';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresManualAccounts } from '../../src/storage/postgres-manual-accounts';
import { apiServerStart } from '../fixtures/api-server';
import { seedBareUser } from '../fixtures/held-data';
import { call, expectAnswer, type Method } from '../fixtures/manual-api';
import { seedAccount, seedBookings, signedIn } from '../fixtures/read-api-data';
import {
  accessRows,
  assignedBookings,
  categoryOf,
  insertAccess,
  ownedAt,
  rowVersion,
  type ShareFixture,
  seedUsers,
  shareKinds,
  sharesPath,
  withShares,
} from '../fixtures/share-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';
const ownedIso = '2026-12-01T08:00:00.000Z';
const grantedIso = '2026-12-05T09:00:00.000Z';
const nowIso = apiServerStart.toISOString();

function sharePath(kind: ShareKind, itemId: string, userId: string): string {
  return `${sharesPath(kind, itemId)}/${userId}`;
}

function send(fixture: ShareFixture, method: Method, path: string, cookie?: string, body?: unknown): Promise<Response> {
  return call(fixture.server, method, path, cookie, body);
}

function raw(fixture: ShareFixture, method: Method, path: string, headers: Record<string, string>): Promise<Response> {
  return fetch(`${fixture.server.base}${path}`, { method, headers, body: '{}' });
}

async function foreignItem(fixture: ShareFixture, kind: ShareKind): Promise<string> {
  if (kind === 'account') return fixture.bob.held.accountId;
  if (kind === 'depot') return fixture.bob.held.depotId;
  const created = await new PostgresManualAccounts(fixture.db).create(
    fixture.bob.userId,
    { bankId: null, displayName: 'Cash', kind: 'cash', currency: 'EUR' },
    ownedAt,
  );
  if (!('id' in created)) throw new Error(created.reason);
  return created.id;
}

function person(username: string) {
  return { username, displayName: username };
}

function aliceShare(kind: ShareKind, fixture: ShareFixture) {
  return {
    userId: fixture.alice.userId,
    ...person('alice'),
    role: 'owner',
    holder: kind === 'account',
    sharedBy: null,
    grantedAt: ownedIso,
  };
}

function bobShare(fixture: ShareFixture, role = 'viewer') {
  return { userId: fixture.bob.userId, ...person('bob'), role, holder: false, sharedBy: person('alice'), grantedAt: nowIso };
}

async function listed(fixture: ShareFixture, kind: ShareKind, cookie = fixture.alice.cookie): Promise<unknown> {
  const response = await send(fixture, 'GET', sharesPath(kind, fixture.items[kind]), cookie);
  expect(response.status).toBe(200);
  return response.json();
}

async function userIds(fixture: ShareFixture, kind: ShareKind): Promise<string[]> {
  return (await accessRows(fixture.sql, kind, fixture.items[kind])).map((row) => row.user_id);
}

describe.skipIf(!databaseAvailable)('shares', () => {
  for (const kind of shareKinds) {
    describe(kind, () => {
      test('the owner lists, grants, changes and revokes shares, and a grant stores who granted it and when', async () => {
        await withShares(async (fixture) => {
          const { alice, bob, sql, items } = fixture;
          expect(await listed(fixture, kind)).toEqual({ shares: [aliceShare(kind, fixture)] });
          const grant = await send(fixture, 'POST', sharesPath(kind, items[kind]), alice.cookie, { username: '  Bob ', role: 'viewer' });
          expect(grant.status).toBe(201);
          expect(await grant.json()).toEqual(bobShare(fixture));
          expect(await accessRows(sql, kind, items[kind])).toEqual([
            { user_id: alice.userId, role: 'owner', granted_by: null, granted_at: ownedAt },
            { user_id: bob.userId, role: 'viewer', granted_by: alice.userId, granted_at: apiServerStart },
          ]);
          expect(await listed(fixture, kind)).toEqual({ shares: [aliceShare(kind, fixture), bobShare(fixture)] });
          const version = await rowVersion(sql, kind, items[kind], bob.userId);
          await expectAnswer(await send(fixture, 'PUT', sharePath(kind, items[kind], bob.userId), alice.cookie, { role: 'viewer' }), 204);
          expect(await rowVersion(sql, kind, items[kind], bob.userId)).toBe(version);
          await expectAnswer(await send(fixture, 'DELETE', sharePath(kind, items[kind], bob.userId), alice.cookie), 204);
          expect(await listed(fixture, kind)).toEqual({ shares: [aliceShare(kind, fixture)] });
          expect(await userIds(fixture, kind)).toEqual([alice.userId]);
        });
      });

      test('the guards run in order: origin, content type, session, body, item role', async () => {
        await withShares(async (fixture) => {
          const { alice, bob, items } = fixture;
          const path = sharesPath(kind, items[kind]);
          const target = sharePath(kind, items[kind], bob.userId);
          const json = { origin: fixture.server.origin, 'content-type': 'application/json' };
          for (const [method, url] of [
            ['POST', path],
            ['PUT', target],
            ['DELETE', target],
          ] as const) {
            await expectAnswer(await raw(fixture, method, url, { ...json, origin: 'http://evil.test' }), 403, 'originRejected');
            await expectAnswer(await raw(fixture, method, url, { ...json, 'content-type': 'text/plain' }), 400, 'invalidRequest');
            await expectAnswer(await raw(fixture, method, url, json), 401, 'signInRequired');
            await expectAnswer(
              await raw(fixture, method, url, { ...json, cookie: alice.cookie, 'content-type': 'text/plain' }),
              400,
              'invalidRequest',
            );
          }
          await expectAnswer(await send(fixture, 'GET', path), 401, 'signInRequired');
          await expectAnswer(await send(fixture, 'POST', path, alice.cookie, { username: 'bob' }), 400, 'invalidRequest');
        });
      });

      test('a viewer and a stranger get notFound on every share route and change nothing', async () => {
        await withShares(async (fixture) => {
          const { alice, bob, sql, items } = fixture;
          await insertAccess(sql, kind, items[kind], bob.userId, 'viewer', alice.userId);
          const carol = await signedIn(fixture.server.app, fixture.carol);
          const before = await accessRows(sql, kind, items[kind]);
          for (const cookie of [bob.cookie, carol]) {
            await expectAnswer(await send(fixture, 'GET', sharesPath(kind, items[kind]), cookie), 404, 'notFound');
            for (const role of ['viewer', ...(kind === 'account' ? ['owner'] : [])])
              await expectAnswer(
                await send(fixture, 'POST', sharesPath(kind, items[kind]), cookie, { username: 'carol', role }),
                404,
                'notFound',
              );
            for (const userId of [alice.userId, bob.userId]) {
              const path = sharePath(kind, items[kind], userId);
              await expectAnswer(await send(fixture, 'PUT', path, cookie, { role: 'viewer' }), 404, 'notFound');
              await expectAnswer(await send(fixture, 'DELETE', path, cookie), 404, 'notFound');
            }
          }
          expect(await accessRows(sql, kind, items[kind])).toEqual(before);
        });
      });

      test('an unknown, foreign or malformed item and a malformed, unknown or unshared user answer notFound and change nothing', async () => {
        await withShares(async (fixture) => {
          const { alice, carol, sql, items } = fixture;
          const foreign = await foreignItem(fixture, kind);
          const before = [await accessRows(sql, kind, items[kind]), await accessRows(sql, kind, foreign)];
          for (const itemId of [missing, foreign, 'not-a-uuid']) {
            await expectAnswer(await send(fixture, 'GET', sharesPath(kind, itemId), alice.cookie), 404, 'notFound');
            await expectAnswer(
              await send(fixture, 'POST', sharesPath(kind, itemId), alice.cookie, { username: 'carol', role: 'viewer' }),
              404,
              'notFound',
            );
            await expectAnswer(
              await send(fixture, 'PUT', sharePath(kind, itemId, carol), alice.cookie, { role: 'viewer' }),
              404,
              'notFound',
            );
            await expectAnswer(await send(fixture, 'DELETE', sharePath(kind, itemId, carol), alice.cookie), 404, 'notFound');
          }
          for (const userId of ['not-a-uuid', missing, carol]) {
            const path = sharePath(kind, items[kind], userId);
            await expectAnswer(await send(fixture, 'PUT', path, alice.cookie, { role: 'viewer' }), 404, 'notFound');
            await expectAnswer(await send(fixture, 'DELETE', path, alice.cookie), 404, 'notFound');
          }
          expect([await accessRows(sql, kind, items[kind]), await accessRows(sql, kind, foreign)]).toEqual(before);
        });
      });

      test('an invalid body or a role the kind does not take answers invalidRequest', async () => {
        await withShares(async (fixture) => {
          const { alice, sql, items } = fixture;
          const path = sharesPath(kind, items[kind]);
          for (const body of [
            {},
            { username: 'bob' },
            { role: 'viewer' },
            { username: '', role: 'viewer' },
            { username: '   ', role: 'viewer' },
            { username: 'b'.repeat(65), role: 'viewer' },
            { username: 7, role: 'viewer' },
            { username: 'bob', role: 'admin' },
            { username: 'bob', role: 'viewer', extra: true },
            [],
            ...(kind === 'account' ? [] : [{ username: 'bob', role: 'owner' }]),
          ])
            await expectAnswer(await send(fixture, 'POST', path, alice.cookie, body), 400, 'invalidRequest');
          await insertAccess(sql, kind, items[kind], fixture.bob.userId, 'viewer', alice.userId);
          const target = sharePath(kind, items[kind], fixture.bob.userId);
          for (const body of [
            {},
            { role: 'admin' },
            { role: 'viewer', username: 'bob' },
            ...(kind === 'account' ? [] : [{ role: 'owner' }]),
          ])
            await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, body), 400, 'invalidRequest');
          expect((await accessRows(sql, kind, items[kind])).map((row) => row.role)).toEqual(['owner', 'viewer']);
        });
      });

      test('every refusal of the store answers its reason, and an item holds at most 20 access rows', async () => {
        await withShares(async (fixture) => {
          const { alice, bob, sql, items } = fixture;
          const path = sharesPath(kind, items[kind]);
          const grant = (username: string, role = 'viewer') => send(fixture, 'POST', path, alice.cookie, { username, role });
          const dave = await seedBareUser(sql, 'dave');
          await sql`update users set disabled_at = now() where id = ${dave}`;
          for (const username of ['nobody', 'dave', 'caro']) await expectAnswer(await grant(username), 404, 'userNotFound');
          await expectAnswer(await grant('ALICE'), 403, 'selfAction');
          for (const self of [alice.userId, alice.userId.toUpperCase()]) {
            const own = sharePath(kind, items[kind], self);
            await expectAnswer(await send(fixture, 'PUT', own, alice.cookie, { role: 'viewer' }), 403, 'selfAction');
            await expectAnswer(await send(fixture, 'DELETE', own, alice.cookie), 403, 'selfAction');
          }
          expect((await grant('bob')).status).toBe(201);
          await expectAnswer(await grant('BOB'), 409, 'alreadyShared');
          if (kind === 'account') await expectAnswer(await grant('bob', 'owner'), 409, 'alreadyShared');
          const users = await seedUsers(sql, 18);
          for (const userId of users.slice(0, 17)) await insertAccess(sql, kind, items[kind], userId, 'viewer', alice.userId);
          expect((await grant('carol')).status).toBe(201);
          await expectAnswer(await grant('user-17'), 409, 'shareLimitReached');
          await expectAnswer(await grant('bob'), 409, 'alreadyShared');
          if (kind === 'account') {
            await insertAccess(sql, 'account', bob.held.accountId, users[17] ?? '', 'owner');
            await expectAnswer(await grant('user-17', 'owner'), 409, 'shareLimitReached');
          }
          expect(await accessRows(sql, kind, items[kind])).toHaveLength(20);
        });
      });

      test('uppercase item and user IDs and usernames work', async () => {
        await withShares(async (fixture) => {
          const { alice, bob, items } = fixture;
          const upper = items[kind].toUpperCase();
          expect((await send(fixture, 'GET', sharesPath(kind, upper), alice.cookie)).status).toBe(200);
          const grant = await send(fixture, 'POST', sharesPath(kind, upper), alice.cookie, { username: 'BOB', role: 'viewer' });
          expect(grant.status).toBe(201);
          expect(await grant.json()).toEqual(bobShare(fixture));
          const target = sharePath(kind, upper, bob.userId.toUpperCase());
          await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, { role: 'viewer' }), 204);
          await expectAnswer(await send(fixture, 'DELETE', target, alice.cookie), 204);
          expect(await listed(fixture, kind)).toEqual({ shares: [aliceShare(kind, fixture)] });
        });
      });
    });
  }

  describe('account co-ownership', () => {
    test('granting or promoting an owner who tracks the same IBAN is ibanTracked, a viewer share or a viewer of that IBAN is not', async () => {
      await withShares(async (fixture) => {
        const { alice, bob, carol, sql, items } = fixture;
        const path = sharesPath('account', items.account);
        await expectAnswer(await send(fixture, 'POST', path, alice.cookie, { username: 'bob', role: 'owner' }), 409, 'ibanTracked');
        expect((await send(fixture, 'POST', path, alice.cookie, { username: 'bob', role: 'viewer' })).status).toBe(201);
        const target = sharePath('account', items.account, bob.userId);
        await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, { role: 'owner' }), 409, 'ibanTracked');
        await insertAccess(sql, 'account', bob.held.accountId, carol, 'viewer');
        const granted = await send(fixture, 'POST', path, alice.cookie, { username: 'carol', role: 'owner' });
        expect(granted.status).toBe(201);
        expect(await granted.json()).toEqual({
          userId: carol,
          ...person('carol'),
          role: 'owner',
          holder: false,
          sharedBy: person('alice'),
          grantedAt: nowIso,
        });
        expect(new Map((await accessRows(sql, 'account', items.account)).map(({ user_id, role }) => [user_id, role]))).toEqual(
          new Map([
            [alice.userId, 'owner'],
            [bob.userId, 'viewer'],
            [carol, 'owner'],
          ]),
        );
      });
    });

    test('a co-owner manages shares as the granter but cannot change or revoke the holder, also by an uppercase id', async () => {
      await withShares(async (fixture) => {
        const { alice, bob, sql, carol, items } = fixture;
        await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
        const cookie = await signedIn(fixture.server.app, carol);
        for (const holderId of [alice.userId, alice.userId.toUpperCase()]) {
          const holder = sharePath('account', items.account, holderId);
          await expectAnswer(await send(fixture, 'PUT', holder, cookie, { role: 'viewer' }), 409, 'holderAccess');
          await expectAnswer(await send(fixture, 'DELETE', holder, cookie), 409, 'holderAccess');
        }
        const grant = await send(fixture, 'POST', sharesPath('account', items.account), cookie, { username: 'bob', role: 'viewer' });
        expect(grant.status).toBe(201);
        expect((await accessRows(sql, 'account', items.account)).find((row) => row.user_id === bob.userId)?.granted_by).toBe(carol);
        const shares = {
          shares: [
            aliceShare('account', fixture),
            { ...bobShare(fixture), sharedBy: person('carol') },
            { userId: carol, ...person('carol'), role: 'owner', holder: false, sharedBy: person('alice'), grantedAt: grantedIso },
          ],
        };
        expect(await listed(fixture, 'account', cookie)).toEqual(shares);
        expect(await listed(fixture, 'account')).toEqual(shares);
        await expectAnswer(await send(fixture, 'DELETE', sharePath('account', items.account, bob.userId), cookie), 204);
        await expectAnswer(await send(fixture, 'PUT', sharePath('account', items.account, carol), alice.cookie, { role: 'viewer' }), 204);
        await expectAnswer(await send(fixture, 'GET', sharesPath('account', items.account), cookie), 404, 'notFound');
        await expectAnswer(await send(fixture, 'PUT', sharePath('account', items.account, carol), alice.cookie, { role: 'owner' }), 204);
        expect((await send(fixture, 'GET', sharesPath('account', items.account), cookie)).status).toBe(200);
      });
    });

    test('a co-owner demotes, promotes and revokes another co-owner', async () => {
      await withShares(async (fixture) => {
        const { alice, sql, carol, items } = fixture;
        const dave = await seedBareUser(sql, 'dave');
        for (const username of ['carol', 'dave'])
          expect(
            (await send(fixture, 'POST', sharesPath('account', items.account), alice.cookie, { username, role: 'owner' })).status,
          ).toBe(201);
        const cookie = await signedIn(fixture.server.app, carol);
        const target = sharePath('account', items.account, dave);
        await expectAnswer(await send(fixture, 'PUT', target, cookie, { role: 'viewer' }), 204);
        expect((await accessRows(sql, 'account', items.account)).find((row) => row.user_id === dave)?.role).toBe('viewer');
        await expectAnswer(await send(fixture, 'PUT', target, cookie, { role: 'owner' }), 204);
        expect((await accessRows(sql, 'account', items.account)).find((row) => row.user_id === dave)?.role).toBe('owner');
        await expectAnswer(await send(fixture, 'DELETE', target, cookie), 204);
        await expectAnswer(await send(fixture, 'DELETE', target, cookie), 404, 'notFound');
        expect(await userIds(fixture, 'account')).toEqual([alice.userId, carol]);
      });
    });

    test('promoting a disabled user to co-owner answers userNotFound and keeps the viewer row', async () => {
      await withShares(async (fixture) => {
        const { alice, sql, items } = fixture;
        const dave = await seedBareUser(sql, 'dave');
        expect(
          (await send(fixture, 'POST', sharesPath('account', items.account), alice.cookie, { username: 'dave', role: 'viewer' })).status,
        ).toBe(201);
        await sql`update users set disabled_at = now() where id = ${dave}`;
        const target = sharePath('account', items.account, dave);
        await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, { role: 'owner' }), 404, 'userNotFound');
        expect((await accessRows(sql, 'account', items.account)).find((row) => row.user_id === dave)?.role).toBe('viewer');
        await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, { role: 'viewer' }), 204);
        await sql`update account_access set role = 'owner' where account_id = ${items.account} and user_id = ${dave}`;
        await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, { role: 'owner' }), 204);
      });
    });

    test('demoting or revoking a co-owner deletes exactly their assignments on that account', async () => {
      await withShares(async (fixture) => {
        const { sql, db, alice, carol, items } = fixture;
        const days = [
          { bookingDate: '2026-01-05', amountMinor: -100n },
          { bookingDate: '2026-01-06', amountMinor: -200n },
        ];
        const categories = new PostgresCategories(db);
        const second = await seedAccount(sql, alice, 'alice-second');
        const here = await seedBookings(sql, items.account, days);
        const there = await seedBookings(sql, second, days);
        for (const account of [items.account, second]) await insertAccess(sql, 'account', account, carol, 'owner', alice.userId);
        const carolsFood = await categoryOf(categories, carol);
        const alicesFood = await categoryOf(categories, alice.userId);
        const assignAll = async () => {
          expect(await categories.assign(carol, [...here, ...there], carolsFood)).toBe('done');
          expect(await categories.assign(alice.userId, here, alicesFood)).toBe('done');
        };
        const unchanged = async () => {
          expect(await assignedBookings(sql, carol, second)).toHaveLength(2);
          expect(await assignedBookings(sql, alice.userId, items.account)).toHaveLength(2);
        };
        const target = sharePath('account', items.account, carol);
        await assignAll();
        await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, { role: 'viewer' }), 204);
        expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
        await unchanged();
        await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, { role: 'owner' }), 204);
        expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
        await assignAll();
        await expectAnswer(await send(fixture, 'DELETE', target, alice.cookie), 204);
        expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
        await unchanged();
      });
    });
  });
});

describe.skipIf(!databaseAvailable)('GET /api/users/lookup', () => {
  const server = sharedServer();
  const longest = 'l'.repeat(64);
  let cookie: string | undefined;

  async function signedInCaller(): Promise<string> {
    if (cookie !== undefined) return cookie;
    const { sql, app } = server();
    const alice = await seedBareUser(sql, 'alice');
    const bob = await seedBareUser(sql, 'bob');
    await sql`update users set display_name = 'Bob Builder' where id = ${bob}`;
    const dave = await seedBareUser(sql, 'dave');
    await sql`update users set disabled_at = now() where id = ${dave}`;
    await seedBareUser(sql, longest);
    cookie = await signedIn(app, alice);
    return cookie;
  }

  async function lookup(query: string, withCookie = true): Promise<Response> {
    const caller = await signedInCaller();
    return server().get(`/api/users/lookup${query}`, withCookie ? caller : undefined);
  }

  test('finds an enabled user by exact username of up to 64 characters regardless of case, the caller included', async () => {
    for (const query of ['?username=bob', '?username=BoB', '?username=%20bob%20', '?username=bob&username=alice']) {
      const response = await lookup(query);
      expect(`${query} ${response.status}`).toBe(`${query} 200`);
      expect(await response.json()).toEqual({ username: 'bob', displayName: 'Bob Builder' });
    }
    expect(await (await lookup('?username=alice')).json()).toEqual(person('alice'));
    const long = await lookup(`?username=${longest.toUpperCase()}`);
    expect(long.status).toBe(200);
    expect(await long.json()).toEqual(person(longest));
  });

  test('a disabled, unknown or near-match username answers userNotFound', async () => {
    for (const query of [
      '?username=dave',
      '?username=DAVE',
      '?username=nobody',
      '?username=bo',
      '?username=bobb',
      '?username=bob_',
      '?username=%25',
    ])
      await expectAnswer(await lookup(query), 404, 'userNotFound');
  });

  test('a missing, empty or over-long username answers invalidRequest', async () => {
    for (const query of ['', '?username=', '?username=%20%20', `?username=${'b'.repeat(65)}`, `?username=${longest}l`, '?name=bob'])
      await expectAnswer(await lookup(query), 400, 'invalidRequest');
  });

  test('without a session it answers signInRequired before checking the query', async () => {
    await expectAnswer(await lookup('?username=bob', false), 401, 'signInRequired');
    await expectAnswer(await lookup('', false), 401, 'signInRequired');
  });
});

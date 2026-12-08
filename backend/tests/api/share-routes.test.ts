import { describe, expect, test } from 'bun:test';
import type { ShareKind } from '../../src/access/share-rules';
import { PostgresManualAccounts } from '../../src/storage/postgres-manual-accounts';
import { apiServerStart } from '../fixtures/api-server';
import { seedBareUser } from '../fixtures/held-data';
import { call, expectAnswer, type Method } from '../fixtures/manual-api';
import { signedIn } from '../fixtures/read-api-data';
import { accessRows, insertAccess, ownedAt, type ShareFixture, seedUsers, shareKinds, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';
const ownedIso = '2026-12-01T08:00:00.000Z';
const grantedIso = '2026-12-05T09:00:00.000Z';
const nowIso = apiServerStart.toISOString();

const bases: Readonly<Record<ShareKind, string>> = {
  account: '/api/accounts',
  depot: '/api/depots',
  manualAccount: '/api/manual-accounts',
};

function sharesPath(kind: ShareKind, itemId: string): string {
  return `${bases[kind]}/${itemId}/shares`;
}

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

async function carolCookie(fixture: ShareFixture): Promise<string> {
  return signedIn(fixture.server.app, fixture.carol);
}

function aliceShare(kind: ShareKind, fixture: ShareFixture) {
  return {
    userId: fixture.alice.userId,
    username: 'alice',
    displayName: 'alice',
    role: 'owner',
    holder: kind === 'account',
    sharedBy: null,
    grantedAt: ownedIso,
  };
}

function bobShare(fixture: ShareFixture, role = 'viewer') {
  return {
    userId: fixture.bob.userId,
    username: 'bob',
    displayName: 'bob',
    role,
    holder: false,
    sharedBy: { username: 'alice', displayName: 'alice' },
    grantedAt: nowIso,
  };
}

async function listed(fixture: ShareFixture, kind: ShareKind, cookie = fixture.alice.cookie): Promise<unknown> {
  const response = await send(fixture, 'GET', sharesPath(kind, fixture.items[kind]), cookie);
  expect(response.status).toBe(200);
  return response.json();
}

describe.skipIf(!databaseAvailable)('share routes', () => {
  for (const kind of shareKinds) {
    describe(kind, () => {
      test('the owner lists, grants, changes and revokes shares', async () => {
        await withShares(async (fixture) => {
          const { alice, bob, items } = fixture;
          expect(await listed(fixture, kind)).toEqual({ shares: [aliceShare(kind, fixture)] });
          const grant = await send(fixture, 'POST', sharesPath(kind, items[kind]), alice.cookie, { username: '  Bob ', role: 'viewer' });
          expect(grant.status).toBe(201);
          expect(await grant.json()).toEqual(bobShare(fixture));
          expect(await listed(fixture, kind)).toEqual({ shares: [aliceShare(kind, fixture), bobShare(fixture)] });
          await expectAnswer(await send(fixture, 'PUT', sharePath(kind, items[kind], bob.userId), alice.cookie, { role: 'viewer' }), 204);
          await expectAnswer(await send(fixture, 'DELETE', sharePath(kind, items[kind], bob.userId), alice.cookie), 204);
          expect(await listed(fixture, kind)).toEqual({ shares: [aliceShare(kind, fixture)] });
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

      test('a viewer and a stranger get notFound on every share route', async () => {
        await withShares(async (fixture) => {
          const { alice, bob, sql, items } = fixture;
          await insertAccess(sql, kind, items[kind], bob.userId, 'viewer', alice.userId);
          const carol = await carolCookie(fixture);
          const before = await accessRows(sql, kind, items[kind]);
          for (const cookie of [bob.cookie, carol]) {
            await expectAnswer(await send(fixture, 'GET', sharesPath(kind, items[kind]), cookie), 404, 'notFound');
            await expectAnswer(
              await send(fixture, 'POST', sharesPath(kind, items[kind]), cookie, { username: 'carol', role: 'viewer' }),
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

      test('an unknown, foreign or malformed item and a malformed or unshared user answer notFound', async () => {
        await withShares(async (fixture) => {
          const { alice, carol, items } = fixture;
          const foreign = await foreignItem(fixture, kind);
          for (const itemId of [missing, foreign, 'not-a-uuid']) {
            await expectAnswer(await send(fixture, 'GET', sharesPath(kind, itemId), alice.cookie), 404, 'notFound');
            await expectAnswer(
              await send(fixture, 'POST', sharesPath(kind, itemId), alice.cookie, { username: 'carol', role: 'viewer' }),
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
        });
      });

      test('an invalid body answers invalidRequest', async () => {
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

      test('every refusal of the store answers its reason', async () => {
        await withShares(async (fixture) => {
          const { alice, sql, items } = fixture;
          const path = sharesPath(kind, items[kind]);
          const dave = await seedBareUser(sql, 'dave');
          await sql`update users set disabled_at = now() where id = ${dave}`;
          await expectAnswer(await send(fixture, 'POST', path, alice.cookie, { username: 'nobody', role: 'viewer' }), 404, 'userNotFound');
          await expectAnswer(await send(fixture, 'POST', path, alice.cookie, { username: 'dave', role: 'viewer' }), 404, 'userNotFound');
          await expectAnswer(await send(fixture, 'POST', path, alice.cookie, { username: 'ALICE', role: 'viewer' }), 403, 'selfAction');
          const own = sharePath(kind, items[kind], alice.userId);
          await expectAnswer(await send(fixture, 'PUT', own, alice.cookie, { role: 'viewer' }), 403, 'selfAction');
          await expectAnswer(await send(fixture, 'DELETE', own, alice.cookie), 403, 'selfAction');
          expect((await send(fixture, 'POST', path, alice.cookie, { username: 'bob', role: 'viewer' })).status).toBe(201);
          await expectAnswer(await send(fixture, 'POST', path, alice.cookie, { username: 'bob', role: 'viewer' }), 409, 'alreadyShared');
          for (const userId of await seedUsers(sql, 18)) await insertAccess(sql, kind, items[kind], userId, 'viewer', alice.userId);
          await expectAnswer(
            await send(fixture, 'POST', path, alice.cookie, { username: 'carol', role: 'viewer' }),
            409,
            'shareLimitReached',
          );
          expect(await accessRows(sql, kind, items[kind])).toHaveLength(20);
        });
      });

      test('uppercase item and user IDs work', async () => {
        await withShares(async (fixture) => {
          const { alice, bob, items } = fixture;
          const upper = items[kind].toUpperCase();
          expect(await listed(fixture, kind)).toEqual({ shares: [aliceShare(kind, fixture)] });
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
    test('granting and promoting an owner who tracks the same IBAN is ibanTracked, a viewer share succeeds', async () => {
      await withShares(async (fixture) => {
        const { alice, bob, items } = fixture;
        const path = sharesPath('account', items.account);
        await expectAnswer(await send(fixture, 'POST', path, alice.cookie, { username: 'bob', role: 'owner' }), 409, 'ibanTracked');
        expect((await send(fixture, 'POST', path, alice.cookie, { username: 'bob', role: 'viewer' })).status).toBe(201);
        const target = sharePath('account', items.account, bob.userId);
        await expectAnswer(await send(fixture, 'PUT', target, alice.cookie, { role: 'owner' }), 409, 'ibanTracked');
        const carol = await send(fixture, 'POST', path, alice.cookie, { username: 'carol', role: 'owner' });
        expect(carol.status).toBe(201);
        expect(await carol.json()).toEqual({
          userId: fixture.carol,
          username: 'carol',
          displayName: 'carol',
          role: 'owner',
          holder: false,
          sharedBy: { username: 'alice', displayName: 'alice' },
          grantedAt: nowIso,
        });
      });
    });

    test('a co-owner manages shares but cannot change or revoke the holder', async () => {
      await withShares(async (fixture) => {
        const { alice, bob, sql, carol, items } = fixture;
        await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
        const cookie = await carolCookie(fixture);
        const holder = sharePath('account', items.account, alice.userId);
        await expectAnswer(await send(fixture, 'PUT', holder, cookie, { role: 'viewer' }), 409, 'holderAccess');
        await expectAnswer(await send(fixture, 'DELETE', holder, cookie), 409, 'holderAccess');
        expect(
          (await send(fixture, 'POST', sharesPath('account', items.account), cookie, { username: 'bob', role: 'viewer' })).status,
        ).toBe(201);
        expect(await listed(fixture, 'account', cookie)).toEqual({
          shares: [
            aliceShare('account', fixture),
            { ...bobShare(fixture), sharedBy: { username: 'carol', displayName: 'carol' } },
            {
              userId: carol,
              username: 'carol',
              displayName: 'carol',
              role: 'owner',
              holder: false,
              sharedBy: { username: 'alice', displayName: 'alice' },
              grantedAt: grantedIso,
            },
          ],
        });
        await expectAnswer(await send(fixture, 'DELETE', sharePath('account', items.account, bob.userId), cookie), 204);
        await expectAnswer(await send(fixture, 'PUT', sharePath('account', items.account, carol), alice.cookie, { role: 'viewer' }), 204);
        await expectAnswer(await send(fixture, 'GET', sharesPath('account', items.account), cookie), 404, 'notFound');
        await expectAnswer(await send(fixture, 'PUT', sharePath('account', items.account, carol), alice.cookie, { role: 'owner' }), 204);
        expect((await send(fixture, 'GET', sharesPath('account', items.account), cookie)).status).toBe(200);
      });
    });
  });
});

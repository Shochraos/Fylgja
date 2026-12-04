import { describe, expect, test } from 'bun:test';
import type { UserRecord } from '../src/auth/auth-store';
import { hashPassword } from '../src/auth/password-hashing';
import { adminUserRoutes } from '../src/http/admin-user-routes';
import type { AppContext } from '../src/http/app-context';
import { routeSpecs } from '../src/http/route-table';
import { type ApiServer, apiServerStart, sessionCookieOf, withServer } from './fixtures/api-server';
import { eachTable, rowCounts, seedHeldData, withHeldLock } from './fixtures/held-data';
import { databaseAvailable } from './fixtures/test-database';

const password = 'a long enough passphrase';
const missing = '00000000-0000-4000-8000-000000000000';
const empty = eachTable(0);
const perLogin = eachTable(1);

async function seedUser(app: AppContext, username: string, isAdmin: boolean): Promise<UserRecord> {
  const user = await app.users.create(
    { username, displayName: username, passwordHash: await hashPassword(password), isAdmin },
    apiServerStart,
  );
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function signIn(server: ApiServer, username: string, secret = password): Promise<string> {
  const response = await server.post('/api/auth/login', { username, password: secret });
  expect(response.status).toBe(200);
  return sessionCookieOf(response);
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: reason });
}

function adminPath(path: string, id: string): string {
  return path.replaceAll(':id', id);
}

test('declares the admin user routes', () => {
  expect(adminUserRoutes.map((spec) => `${spec.access} ${spec.method} ${spec.path}`)).toEqual([
    'admin GET /api/admin/users',
    'admin POST /api/admin/users/:id/admin',
    'admin POST /api/admin/users/:id/disable',
    'admin POST /api/admin/users/:id/enable',
    'admin POST /api/admin/users/:id/password-reset',
    'admin DELETE /api/admin/users/:id',
  ]);
});

describe.skipIf(!databaseAvailable)('admin user routes', () => {
  test('every admin route refuses a signed-in non-admin with 403 adminRequired', async () => {
    await withServer(async (server) => {
      const root = await seedUser(server.app, 'root', true);
      await seedUser(server.app, 'bob', false);
      const cookie = await signIn(server, 'bob');
      const guarded = routeSpecs().filter((spec) => spec.access === 'admin');
      expect(guarded.length).toBeGreaterThanOrEqual(8);
      for (const spec of guarded) {
        const path = adminPath(spec.path, root.id);
        const response = spec.method === 'GET' ? await server.get(path, cookie) : await server.send(spec.method, path, {}, cookie);
        expect(`${spec.method} ${spec.path} ${response.status}`).toBe(`${spec.method} ${spec.path} 403`);
        expect(await response.json()).toEqual({ error: 'adminRequired' });
      }
      expect(await server.app.users.findById(root.id)).toMatchObject({ isAdmin: true, disabled: false });
    });
  });

  test('lists users without password hashes', async () => {
    await withServer(async (server) => {
      const root = await seedUser(server.app, 'root', true);
      const bob = await seedUser(server.app, 'bob', false);
      const cookie = await signIn(server, 'root');
      const response = await server.get('/api/admin/users', cookie);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain('passwordHash');
      expect(text).not.toContain('$argon2');
      const created = apiServerStart.toISOString();
      const common = { disabled: false, hasPassword: true, hasIdentity: false, createdAt: created };
      expect(JSON.parse(text)).toEqual({
        users: [
          { id: bob.id, username: 'bob', displayName: 'bob', isAdmin: false, ...common },
          { id: root.id, username: 'root', displayName: 'root', isAdmin: true, ...common },
        ],
      });
    });
  });

  test('refuses to demote the only admin, even themselves', async () => {
    await withServer(async (server) => {
      const root = await seedUser(server.app, 'root', true);
      const cookie = await signIn(server, 'root');
      await expectFailure(await server.post(`/api/admin/users/${root.id}/admin`, { admin: false }, cookie), 403, 'lastAdmin');
      expect(await server.app.users.findById(root.id)).toMatchObject({ isAdmin: true });
    });
  });

  test('a demoted admin loses admin access on the next request without signing in again', async () => {
    await withServer(async (server) => {
      await seedUser(server.app, 'root', true);
      const second = await seedUser(server.app, 'second', true);
      const rootCookie = await signIn(server, 'root');
      const secondCookie = await signIn(server, 'second');
      expect((await server.get('/api/admin/users', secondCookie)).status).toBe(200);
      expect((await server.post(`/api/admin/users/${second.id}/admin`, { admin: false }, rootCookie)).status).toBe(204);
      await expectFailure(await server.get('/api/admin/users', secondCookie), 403, 'adminRequired');
      expect((await server.get('/api/auth/me', secondCookie)).status).toBe(200);
      expect((await server.post(`/api/admin/users/${second.id}/admin`, { admin: true }, rootCookie)).status).toBe(204);
      expect((await server.get('/api/admin/users', secondCookie)).status).toBe(200);
    });
  });

  test('an admin may demote themselves while another admin remains', async () => {
    await withServer(async (server) => {
      const root = await seedUser(server.app, 'root', true);
      await seedUser(server.app, 'second', true);
      const cookie = await signIn(server, 'root');
      expect((await server.post(`/api/admin/users/${root.id}/admin`, { admin: false }, cookie)).status).toBe(204);
      await expectFailure(await server.get('/api/admin/users', cookie), 403, 'adminRequired');
    });
  });

  test('disable ends the user session at once and enable lets them sign in again', async () => {
    await withServer(async (server) => {
      await seedUser(server.app, 'root', true);
      const bob = await seedUser(server.app, 'bob', false);
      const rootCookie = await signIn(server, 'root');
      const bobCookie = await signIn(server, 'bob');
      expect((await server.post(`/api/admin/users/${bob.id}/disable`, {}, rootCookie)).status).toBe(204);
      await expectFailure(await server.get('/api/auth/me', bobCookie), 401, 'signInRequired');
      await expectFailure(await server.post('/api/auth/login', { username: 'bob', password }), 403, 'accountDisabled');
      expect((await server.post(`/api/admin/users/${bob.id}/enable`, {}, rootCookie)).status).toBe(204);
      await expectFailure(await server.get('/api/auth/me', bobCookie), 401, 'signInRequired');
      expect((await server.get('/api/auth/me', await signIn(server, 'bob'))).status).toBe(200);
    });
  });

  test('a password reset returns a temporary password once that forces a change', async () => {
    await withServer(async (server) => {
      await seedUser(server.app, 'root', true);
      const bob = await seedUser(server.app, 'bob', false);
      const rootCookie = await signIn(server, 'root');
      const bobCookie = await signIn(server, 'bob');
      const response = await server.post(`/api/admin/users/${bob.id}/password-reset`, {}, rootCookie);
      expect(response.status).toBe(200);
      const { temporaryPassword } = (await response.json()) as { temporaryPassword: string };
      expect(temporaryPassword).toMatch(/^[A-Za-z0-9_-]{20}$/);
      await expectFailure(await server.get('/api/auth/me', bobCookie), 401, 'signInRequired');
      await expectFailure(await server.post('/api/auth/login', { username: 'bob', password }), 401, 'credentialsRejected');
      const fresh = await signIn(server, 'bob', temporaryPassword);
      expect(await (await server.get('/api/auth/me', fresh)).json()).toMatchObject({ user: { mustChangePassword: true } });
      await expectFailure(await server.get('/api/admin/users', fresh), 403, 'passwordChangeRequired');
      expect((await server.post('/api/auth/password', { next: 'bob chose a new one' }, fresh)).status).toBe(204);
      expect(await (await server.get('/api/auth/me', fresh)).json()).toMatchObject({ user: { mustChangePassword: false } });
      const second = await server.post(`/api/admin/users/${bob.id}/password-reset`, {}, rootCookie);
      expect(((await second.json()) as { temporaryPassword: string }).temporaryPassword).not.toBe(temporaryPassword);
    });
  });

  test('delete removes the user, their login and its data and keeps the other user data', async () => {
    await withServer(async (server) => {
      const root = await seedUser(server.app, 'root', true);
      const bob = await seedUser(server.app, 'bob', false);
      await seedHeldData(server.sql, root.id, 'root-login');
      await seedHeldData(server.sql, bob.id, 'bob-login');
      const rootCookie = await signIn(server, 'root');
      const bobCookie = await signIn(server, 'bob');
      expect((await server.send('DELETE', `/api/admin/users/${bob.id}`, {}, rootCookie)).status).toBe(204);
      expect(await rowCounts(server.sql)).toEqual(perLogin);
      expect(await server.sql`select login_key from bank_logins`).toEqual([{ login_key: 'root-login' }]);
      expect(await server.app.users.findById(bob.id)).toBeUndefined();
      await expectFailure(await server.get('/api/auth/me', bobCookie), 401, 'signInRequired');
      await expectFailure(await server.send('DELETE', `/api/admin/users/${bob.id}`, {}, rootCookie), 404, 'notFound');
    });
  });

  test('delete answers 409 syncRunning and deletes nothing while a sync holds the login', async () => {
    await withServer(async (server) => {
      await seedUser(server.app, 'root', true);
      const bob = await seedUser(server.app, 'bob', false);
      const held = await seedHeldData(server.sql, bob.id, 'bob-login');
      const rootCookie = await signIn(server, 'root');
      await withHeldLock(server.sql, `finance-tracker-login:${held.loginKey}`, async () => {
        await expectFailure(await server.send('DELETE', `/api/admin/users/${bob.id}`, {}, rootCookie), 409, 'syncRunning');
      });
      expect(await rowCounts(server.sql)).toEqual(perLogin);
      expect(await server.app.users.findById(bob.id)).toBeDefined();
    });
  });

  test('delete succeeds despite an interrupted journal', async () => {
    await withServer(async (server) => {
      await seedUser(server.app, 'root', true);
      const bob = await seedUser(server.app, 'bob', false);
      const held = await seedHeldData(server.sql, bob.id, 'bob-login');
      await server.sql`update bank_logins set run_started_at = now() where id = ${held.loginId}`;
      const rootCookie = await signIn(server, 'root');
      expect((await server.send('DELETE', `/api/admin/users/${bob.id}`, {}, rootCookie)).status).toBe(204);
      expect(await rowCounts(server.sql)).toEqual(empty);
    });
  });

  test('an admin may not disable or delete themselves', async () => {
    await withServer(async (server) => {
      const root = await seedUser(server.app, 'root', true);
      await seedUser(server.app, 'second', true);
      const cookie = await signIn(server, 'root');
      await expectFailure(await server.post(`/api/admin/users/${root.id}/disable`, {}, cookie), 403, 'selfAction');
      await expectFailure(await server.send('DELETE', `/api/admin/users/${root.id}`, {}, cookie), 403, 'selfAction');
      expect(await server.app.users.findById(root.id)).toMatchObject({ disabled: false });
    });
  });

  test('an unknown or malformed id answers 404 notFound and a bad admin flag 400', async () => {
    await withServer(async (server) => {
      const root = await seedUser(server.app, 'root', true);
      const cookie = await signIn(server, 'root');
      for (const id of [missing, 'not-a-uuid']) {
        for (const spec of adminUserRoutes.filter((route) => route.path.includes(':id'))) {
          const response = await server.send(spec.method as 'POST' | 'DELETE', adminPath(spec.path, id), { admin: true }, cookie);
          expect(`${spec.method} ${spec.path} ${response.status}`).toBe(`${spec.method} ${spec.path} 404`);
          expect(await response.json()).toEqual({ error: 'notFound' });
        }
      }
      await expectFailure(await server.post(`/api/admin/users/${root.id}/admin`, { admin: 'yes' }, cookie), 400, 'invalidRequest');
      await expectFailure(await server.post(`/api/admin/users/${root.id}/admin`, {}, cookie), 400, 'invalidRequest');
    });
  });
});

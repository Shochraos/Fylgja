import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { UserRecord } from '../src/auth/auth-store';
import { hashPassword } from '../src/auth/password-hashing';
import { type AppContext, createAppContext } from '../src/http/app-context';
import { authRoutes } from '../src/http/auth-routes';
import { routeSpecs } from '../src/http/route-table';
import { startServer } from '../src/http/server';
import { userJson } from '../src/http/user-json';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { newKey, withClient } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const start = new Date('2026-12-04T10:00:00.000Z');
const alicePassword = 'alice correct horse';
const bobPassword = 'bob battery staple';
const nextPassword = 'a brand new passphrase';

interface Harness {
  readonly app: AppContext;
  readonly sql: SQL;
  readonly texts: string[];
  readonly post: (path: string, body: unknown, cookie?: string) => Promise<Response>;
  readonly get: (path: string, cookie?: string) => Promise<Response>;
}

async function withServer(run: (harness: Harness) => Promise<void>): Promise<void> {
  await withTestDatabase(async (url) => {
    const db = openDatabase(url);
    const settings = { databaseUrl: url, sessionKey: await newKey(), publicUrl: undefined, trustedProxies: [], port: 0 };
    const app = createAppContext(db, settings, () => start);
    const server = startServer(app, { port: 0, hostname: '127.0.0.1' });
    const base = `http://127.0.0.1:${server.port}`;
    const texts: string[] = [];
    const recorded = async (response: Response): Promise<Response> => {
      texts.push(await response.clone().text());
      return response;
    };
    const post = async (path: string, body: unknown, cookie?: string): Promise<Response> => {
      const headers: Record<string, string> = { origin: base, 'content-type': 'application/json' };
      if (cookie !== undefined) headers.cookie = cookie;
      return recorded(await fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body), headers }));
    };
    const get = async (path: string, cookie?: string): Promise<Response> =>
      recorded(await fetch(`${base}${path}`, cookie === undefined ? {} : { headers: { cookie } }));
    try {
      await withClient(url, (sql) => run({ app, sql, texts, post, get }));
    } finally {
      await server.stop(true);
      await closeDatabase(db);
    }
  });
}

async function seedUser(app: AppContext, username: string, password: string): Promise<UserRecord> {
  const user = await app.users.create(
    { username, displayName: username, passwordHash: await hashPassword(password), isAdmin: false },
    start,
  );
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

function sessionCookieOf(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(await response.json()).toEqual({ error: reason });
}

function expectNoSecrets(texts: readonly string[]): void {
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) {
    expect(text).not.toContain('passwordHash');
    expect(text).not.toContain('$argon2');
  }
}

test('userJson exposes the public fields and never the hash', () => {
  const user: UserRecord = {
    id: 'id-1',
    username: 'alice',
    displayName: 'Alice',
    passwordHash: '$argon2id$secret',
    isAdmin: false,
    disabled: false,
    mustChangePassword: true,
    createdAt: start,
  };
  expect(userJson(user)).toEqual({
    id: 'id-1',
    username: 'alice',
    displayName: 'Alice',
    isAdmin: false,
    mustChangePassword: true,
    hasPassword: true,
  });
  expect(userJson({ ...user, passwordHash: null }).hasPassword).toBe(false);
});

test('declares the auth routes with their access', () => {
  expect(authRoutes.map((spec) => `${spec.access} ${spec.method} ${spec.path}`)).toEqual([
    'public GET /api/auth/options',
    'public POST /api/auth/login',
    'public POST /api/auth/register',
    'session POST /api/auth/logout',
    'session GET /api/auth/me',
    'session POST /api/auth/password',
  ]);
});

test('routeSpecs marks exactly me, password and logout as duringPasswordChange', () => {
  const marked = routeSpecs()
    .filter((spec) => spec.duringPasswordChange === true)
    .map((spec) => `${spec.method} ${spec.path}`)
    .sort();
  expect(marked).toEqual(['GET /api/auth/me', 'POST /api/auth/logout', 'POST /api/auth/password']);
});

describe.skipIf(!databaseAvailable)('auth routes', () => {
  test('options report registration and no OIDC', async () => {
    await withServer(async ({ app, get }) => {
      expect(await (await get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
      await app.appSettings.setRegistrationOpen(true, start);
      expect(await (await get('/api/auth/options')).json()).toEqual({ registration: true, oidc: null });
    });
  });

  test('login sets a session cookie with exactly the R12 attributes and a new session each time', async () => {
    await withServer(async ({ app, sql, get, post, texts }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      const bob = await seedUser(app, 'bob', bobPassword);
      const first = await post('/api/auth/login', { username: 'Alice', password: alicePassword });
      expect(first.status).toBe(200);
      expect(first.headers.get('set-cookie')).toMatch(
        /^ft_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/,
      );
      expect(await first.json()).toEqual({ user: userJson(alice) });
      const second = await post('/api/auth/login', { username: 'alice', password: alicePassword });
      expect(second.status).toBe(200);
      expect(sessionCookieOf(second)).not.toBe(sessionCookieOf(first));
      const bobLogin = await post('/api/auth/login', { username: 'bob', password: bobPassword });
      const rows = await sql`select user_id from sessions where user_id = ${alice.id}`;
      expect(rows.length).toBe(2);
      expect(await (await get('/api/auth/me', sessionCookieOf(first))).json()).toEqual({ user: userJson(alice) });
      expect(await (await get('/api/auth/me', sessionCookieOf(second))).json()).toEqual({ user: userJson(alice) });
      expect(await (await get('/api/auth/me', sessionCookieOf(bobLogin))).json()).toEqual({ user: userJson(bob) });
      expectNoSecrets(texts);
    });
  });

  test('a wrong password is rejected and the sixth failure is throttled', async () => {
    await withServer(async ({ app, post, texts }) => {
      await seedUser(app, 'alice', alicePassword);
      await seedUser(app, 'bob', bobPassword);
      await expectFailure(await post('/api/auth/login', { username: 'nobody', password: alicePassword }), 401, 'credentialsRejected');
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await expectFailure(await post('/api/auth/login', { username: 'alice', password: bobPassword }), 401, 'credentialsRejected');
      }
      await expectFailure(await post('/api/auth/login', { username: 'alice', password: alicePassword }), 429, 'tooManyAttempts');
      expect((await post('/api/auth/login', { username: 'bob', password: bobPassword })).status).toBe(200);
      for (const text of texts) {
        expect(text).not.toContain(alicePassword);
        expect(text).not.toContain(bobPassword);
      }
    });
  });

  test('a disabled user cannot sign in', async () => {
    await withServer(async ({ app, sql, post }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      await sql`update users set disabled_at = now() where id = ${alice.id}`;
      await expectFailure(await post('/api/auth/login', { username: 'alice', password: alicePassword }), 403, 'accountDisabled');
    });
  });

  test('a body that is not a JSON object answers 400 invalidRequest', async () => {
    await withServer(async ({ post }) => {
      await expectFailure(await post('/api/auth/login', ['alice']), 400, 'invalidRequest');
      await expectFailure(await post('/api/auth/register', 'alice'), 400, 'invalidRequest');
    });
  });

  test('register is refused while closed and creates a signed-in member while open', async () => {
    await withServer(async ({ app, get, post, texts }) => {
      await expectFailure(await post('/api/auth/register', { username: 'carol', password: alicePassword }), 403, 'registrationClosed');
      expect(await app.users.findByUsername('carol')).toBeUndefined();
      await app.appSettings.setRegistrationOpen(true, start);
      const created = await post('/api/auth/register', { username: 'Carol', password: alicePassword, displayName: 'Carol C' });
      expect(created.status).toBe(201);
      const body = (await created.json()) as { user: Record<string, unknown> };
      expect(body.user).toEqual({
        id: expect.any(String),
        username: 'carol',
        displayName: 'Carol C',
        isAdmin: false,
        mustChangePassword: false,
        hasPassword: true,
      });
      expect(await (await get('/api/auth/me', sessionCookieOf(created))).json()).toEqual(body);
      await expectFailure(await post('/api/auth/register', { username: 'carol', password: alicePassword }), 409, 'usernameTaken');
      await expectFailure(await post('/api/auth/register', { username: 'dave', password: 'short' }), 400, 'passwordInvalid');
      await expectFailure(await post('/api/auth/register', { username: '!', password: alicePassword }), 400, 'usernameInvalid');
      expectNoSecrets(texts);
    });
  });

  test('logout removes the session and clears the cookie', async () => {
    await withServer(async ({ app, sql, get, post }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      const kept = sessionCookieOf(await post('/api/auth/login', { username: 'alice', password: alicePassword }));
      const cookie = sessionCookieOf(await post('/api/auth/login', { username: 'alice', password: alicePassword }));
      const out = await post('/api/auth/logout', {}, cookie);
      expect(out.status).toBe(204);
      expect(out.headers.get('set-cookie')).toBe('ft_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
      expect(await out.text()).toBe('');
      await expectFailure(await get('/api/auth/me', cookie), 401, 'signInRequired');
      await expectFailure(await post('/api/auth/logout', {}, cookie), 401, 'signInRequired');
      expect((await sql`select id from sessions where user_id = ${alice.id}`).length).toBe(1);
      expect((await get('/api/auth/me', kept)).status).toBe(200);
    });
  });

  test('me requires a session', async () => {
    await withServer(async ({ get }) => {
      await expectFailure(await get('/api/auth/me'), 401, 'signInRequired');
    });
  });

  test('a must-change user changes the password without current and then reaches me', async () => {
    await withServer(async ({ app, get, post, texts }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      await app.users.setPassword(alice.id, await hashPassword(alicePassword), true, start);
      const login = await post('/api/auth/login', { username: 'alice', password: alicePassword });
      expect(login.status).toBe(200);
      expect(((await login.json()) as { user: { mustChangePassword: boolean } }).user.mustChangePassword).toBe(true);
      const cookie = sessionCookieOf(login);
      const before = await get('/api/auth/me', cookie);
      expect(((await before.json()) as { user: { mustChangePassword: boolean } }).user.mustChangePassword).toBe(true);
      await expectFailure(await post('/api/auth/password', { next: 'short' }, cookie), 400, 'passwordInvalid');
      const changed = await post('/api/auth/password', { next: nextPassword }, cookie);
      expect(changed.status).toBe(204);
      expect(await changed.text()).toBe('');
      const after = await get('/api/auth/me', cookie);
      expect(after.status).toBe(200);
      expect(await after.json()).toEqual({ user: { ...userJson(alice), mustChangePassword: false } });
      await expectFailure(await post('/api/auth/login', { username: 'alice', password: alicePassword }), 401, 'credentialsRejected');
      expect((await post('/api/auth/login', { username: 'alice', password: nextPassword })).status).toBe(200);
      expectNoSecrets(texts);
    });
  });

  test('a password change needs the current password and ends the other sessions only', async () => {
    await withServer(async ({ app, get, post }) => {
      await seedUser(app, 'alice', alicePassword);
      await seedUser(app, 'bob', bobPassword);
      const other = sessionCookieOf(await post('/api/auth/login', { username: 'alice', password: alicePassword }));
      const cookie = sessionCookieOf(await post('/api/auth/login', { username: 'alice', password: alicePassword }));
      const bob = sessionCookieOf(await post('/api/auth/login', { username: 'bob', password: bobPassword }));
      await expectFailure(await post('/api/auth/password', { next: nextPassword }, cookie), 400, 'currentPasswordRejected');
      await expectFailure(
        await post('/api/auth/password', { current: bobPassword, next: nextPassword }, cookie),
        400,
        'currentPasswordRejected',
      );
      await expectFailure(await post('/api/auth/password', { current: alicePassword, next: nextPassword }), 401, 'signInRequired');
      const changed = await post('/api/auth/password', { current: alicePassword, next: nextPassword }, cookie);
      expect(changed.status).toBe(204);
      expect((await get('/api/auth/me', cookie)).status).toBe(200);
      await expectFailure(await get('/api/auth/me', other), 401, 'signInRequired');
      expect((await get('/api/auth/me', bob)).status).toBe(200);
    });
  });
});

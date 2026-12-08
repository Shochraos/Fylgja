import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { UserRecord } from '../../src/auth/auth-store';
import { hashPassword } from '../../src/auth/password-hashing';
import { newSessionToken } from '../../src/auth/session-token';
import type { AppContext } from '../../src/http/app-context';
import { createAuthRoutes } from '../../src/http/auth-routes';
import { userJson } from '../../src/http/user-json';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { publicRoutes, routeKeys, servedRoutes, withOfflineContext } from '../fixtures/api-routes';
import { apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { cookieParts } from '../fixtures/cookie-parts';
import { databaseAvailable } from '../fixtures/test-database';

const start = apiServerStart;
const clearedCookie = 'ft_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
const sessionAttributes = ['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Lax', 'Secure'];
const alicePassword = 'alice correct horse';
const bobPassword = 'bob battery staple';
const nextPassword = 'a brand new passphrase';
const sampleId = '00000000-0000-4000-8000-000000000001';

let verifySpy: ReturnType<typeof spyOn<typeof Bun.password, 'verify'>> | undefined;

afterEach(() => {
  verifySpy?.mockRestore();
  verifySpy = undefined;
});

function meOf(user: UserRecord) {
  return { user: userJson(user), hasPhoto: false, preferences: defaultPreferences };
}

async function seedUser(app: AppContext, username: string, password: string): Promise<UserRecord> {
  const user = await app.users.create(
    { username, displayName: username, passwordHash: await hashPassword(password), isAdmin: false },
    start,
  );
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function expectFailure(response: Response, status: number, reason: string, cookie: string | null = null): Promise<void> {
  expect(response.status).toBe(status);
  expect(cookieParts(response.headers.get('set-cookie'))).toEqual(cookieParts(cookie));
  expect(await response.json()).toEqual({ error: reason });
}

function expectNoSecrets(texts: readonly string[]): void {
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) {
    expect(text).not.toContain('passwordHash');
    expect(text).not.toContain('$argon2');
  }
}

test('declares the auth routes', async () => {
  expect(await withOfflineContext((context) => routeKeys(createAuthRoutes(context)))).toEqual([
    'GET /options',
    'POST /login',
    'POST /register',
    'POST /logout',
    'GET /me',
    'POST /password',
  ]);
});

describe.skipIf(!databaseAvailable)('auth routes', () => {
  test('without a cookie, exactly logout, me and password of the auth routes answer signInRequired', async () => {
    await withServer(async ({ get, post }) => {
      const guarded: string[] = [];
      for (const [method, path] of [
        ['GET', '/api/auth/options'],
        ['POST', '/api/auth/login'],
        ['POST', '/api/auth/register'],
        ['POST', '/api/auth/logout'],
        ['GET', '/api/auth/me'],
        ['POST', '/api/auth/password'],
      ] as const) {
        const response = method === 'GET' ? await get(path) : await post(path, {});
        if ((await response.text()) === '{"error":"signInRequired"}') guarded.push(`${method} ${path}`);
      }
      expect(guarded).toEqual(['POST /api/auth/logout', 'GET /api/auth/me', 'POST /api/auth/password']);
    });
  });

  test('a must-change session reaches exactly me, password and logout', async () => {
    await withServer(async ({ app, get, send }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      await app.users.setPassword(alice.id, await hashPassword(alicePassword), true, start);
      const reached: string[] = [];
      for (const route of await servedRoutes()) {
        if (publicRoutes.includes(route)) continue;
        const [method = '', template = ''] = route.split(' ');
        const path = template.replaceAll(/:[A-Za-z]+/g, sampleId);
        const { token, hash } = newSessionToken();
        await app.sessions.create(alice.id, hash, start);
        const cookie = `ft_session=${token}`;
        const response = method === 'GET' ? await get(path, cookie) : await send(method as 'POST' | 'PUT' | 'DELETE', path, {}, cookie);
        if ((await response.text()) !== '{"error":"passwordChangeRequired"}') reached.push(route);
      }
      expect(reached.sort()).toEqual(['GET /api/auth/me', 'POST /api/auth/logout', 'POST /api/auth/password']);
    });
  });

  test('a login with a non-string or missing username still runs the dummy password verification', async () => {
    await withServer(async ({ app, post }) => {
      await seedUser(app, 'alice', alicePassword);
      verifySpy = spyOn(Bun.password, 'verify');
      for (const body of [
        { username: 42, password: alicePassword },
        { username: { name: 'alice' }, password: alicePassword },
        { password: alicePassword },
      ]) {
        await expectFailure(await post('/api/auth/login', body), 401, 'credentialsRejected');
      }
      expect(verifySpy).toHaveBeenCalledTimes(3);
    });
  });

  test('options report registration and no OIDC', async () => {
    await withServer(async ({ app, get }) => {
      expect(await (await get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
      await app.config.update((current) => ({ ...current, registrationOpen: true }));
      expect(await (await get('/api/auth/options')).json()).toEqual({ registration: true, oidc: null });
    });
  });

  test('login sets a session cookie with exactly the R12 attributes and a new session each time', async () => {
    await withServer(async ({ app, sql, get, post, texts }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      const bob = await seedUser(app, 'bob', bobPassword);
      const first = await post('/api/auth/login', { username: 'Alice', password: alicePassword });
      expect(first.status).toBe(200);
      const [pair, ...attributes] = cookieParts(first.headers.get('set-cookie'));
      expect(pair).toMatch(/^ft_session=[A-Za-z0-9_-]{43}$/);
      expect(attributes).toEqual(sessionAttributes);
      expect(await first.json()).toEqual({ user: userJson(alice) });
      const second = await post('/api/auth/login', { username: 'alice', password: alicePassword });
      expect(second.status).toBe(200);
      expect(sessionCookieOf(second)).not.toBe(sessionCookieOf(first));
      const bobLogin = await post('/api/auth/login', { username: 'bob', password: bobPassword });
      const rows = await sql`select user_id from sessions where user_id = ${alice.id}`;
      expect(rows.length).toBe(2);
      expect(await (await get('/api/auth/me', sessionCookieOf(first))).json()).toEqual(meOf(alice));
      expect(await (await get('/api/auth/me', sessionCookieOf(second))).json()).toEqual(meOf(alice));
      expect(await (await get('/api/auth/me', sessionCookieOf(bobLogin))).json()).toEqual(meOf(bob));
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
      await app.config.update((current) => ({ ...current, registrationOpen: true }));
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
        passwordChangedAt: start.toISOString(),
      });
      expect(await (await get('/api/auth/me', sessionCookieOf(created))).json()).toEqual({
        ...body,
        hasPhoto: false,
        preferences: defaultPreferences,
      });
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
      expect(cookieParts(out.headers.get('set-cookie'))).toEqual(cookieParts(clearedCookie));
      expect(await out.text()).toBe('');
      await expectFailure(await get('/api/auth/me', cookie), 401, 'signInRequired');
      await expectFailure(await post('/api/auth/logout', {}, cookie), 401, 'signInRequired', clearedCookie);
      expect((await sql`select id from sessions where user_id = ${alice.id}`).length).toBe(1);
      expect((await get('/api/auth/me', kept)).status).toBe(200);
    });
  });

  test('logout with an unknown, expired or missing cookie answers 401 and clears the cookie', async () => {
    await withServer(async ({ app, get, post }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      const unknown = `ft_session=${newSessionToken().token}`;
      await expectFailure(await post('/api/auth/logout', {}, unknown), 401, 'signInRequired', clearedCookie);
      const { token, hash } = newSessionToken();
      await app.sessions.create(alice.id, hash, new Date(start.getTime() - 8 * 86_400_000));
      await expectFailure(await post('/api/auth/logout', {}, `ft_session=${token}`), 401, 'signInRequired', clearedCookie);
      await expectFailure(await post('/api/auth/logout', {}), 401, 'signInRequired', clearedCookie);
      await expectFailure(await get('/api/auth/me', unknown), 401, 'signInRequired');
      await expectFailure(await post('/api/auth/password', { next: nextPassword }, unknown), 401, 'signInRequired');
    });
  });

  test('me answers the user, no photo and the default preferences for a fresh user', async () => {
    await withServer(async ({ app, get, post }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      const cookie = sessionCookieOf(await post('/api/auth/login', { username: 'alice', password: alicePassword }));
      const response = await get('/api/auth/me', cookie);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ user: userJson(alice), hasPhoto: false, preferences: defaultPreferences });
    });
  });

  test('me answers a stored photo and stored preferences', async () => {
    await withServer(async ({ app, get, post }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      await app.preferences.change(alice.id, { theme: 'dark', colourScheme: 'nord' }, start);
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
      expect(await app.photos.replace(alice.id, { contentType: 'image/png', bytes: png }, start)).toBe('saved');
      const cookie = sessionCookieOf(await post('/api/auth/login', { username: 'alice', password: alicePassword }));
      expect(await (await get('/api/auth/me', cookie)).json()).toEqual({
        user: userJson(alice),
        hasPhoto: true,
        preferences: { ...defaultPreferences, theme: 'dark', colourScheme: 'nord' },
      });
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
      expect(await after.json()).toEqual({ ...meOf(alice), user: { ...userJson(alice), mustChangePassword: false } });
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

  test('wrong current passwords count against the sign-in throttle', async () => {
    await withServer(async ({ app, get, post }) => {
      await seedUser(app, 'alice', alicePassword);
      const cookie = sessionCookieOf(await post('/api/auth/login', { username: 'alice', password: alicePassword }));
      const wrong = { current: bobPassword, next: nextPassword };
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await expectFailure(await post('/api/auth/password', wrong, cookie), 400, 'currentPasswordRejected');
      }
      await expectFailure(await post('/api/auth/password', { current: alicePassword, next: 'short' }, cookie), 400, 'passwordInvalid');
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await expectFailure(await post('/api/auth/password', wrong, cookie), 400, 'currentPasswordRejected');
      }
      const right = { current: alicePassword, next: nextPassword };
      await expectFailure(await post('/api/auth/password', right, cookie), 429, 'tooManyAttempts');
      await expectFailure(await post('/api/auth/login', { username: 'alice', password: alicePassword }), 429, 'tooManyAttempts');
      expect((await get('/api/auth/me', cookie)).status).toBe(200);
    });
  });
});

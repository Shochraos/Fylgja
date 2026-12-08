import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { createSetupRoutes } from '../../src/http/setup-routes';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { routeKeys, servedRoutes, withOfflineContext } from '../fixtures/api-routes';
import { apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { databaseAvailable } from '../fixtures/test-database';

let hashSpy: ReturnType<typeof spyOn<typeof Bun.password, 'hash'>> | undefined;

afterEach(() => {
  hashSpy?.mockRestore();
  hashSpy = undefined;
});

const password = 'correct horse battery';

test('serves the setup routes', async () => {
  expect(await withOfflineContext((context) => routeKeys(createSetupRoutes(context)))).toEqual(['GET /', 'POST /']);
  const listed = await servedRoutes();
  expect(listed).toContain('GET /api/setup');
  expect(listed).toContain('POST /api/setup');
});

describe.skipIf(!databaseAvailable)('setup routes', () => {
  test('setup creates the first admin, signs in and then closes', async () => {
    await withServer(async ({ get, post, texts }) => {
      expect(await (await get('/api/setup')).json()).toEqual({ needed: true });
      const created = await post('/api/setup', { username: 'Root', password, displayName: 'The Admin' });
      expect(created.status).toBe(201);
      const body = (await created.json()) as { user: Record<string, unknown> };
      expect(body.user).toEqual({
        id: expect.any(String),
        username: 'root',
        displayName: 'The Admin',
        isAdmin: true,
        mustChangePassword: false,
        hasPassword: true,
        passwordChangedAt: apiServerStart.toISOString(),
      });
      const cookie = sessionCookieOf(created);
      expect(cookie).toMatch(/^ft_session=[A-Za-z0-9_-]{43}$/);
      const me = await get('/api/auth/me', cookie);
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual({ user: body.user, hasPhoto: false, preferences: defaultPreferences });
      expect(await (await get('/api/setup')).json()).toEqual({ needed: false });
      const again = await post('/api/setup', { username: 'other', password });
      expect(again.status).toBe(403);
      expect(again.headers.get('set-cookie')).toBeNull();
      expect(await again.json()).toEqual({ error: 'setupClosed' });
      for (const text of texts) {
        expect(text).not.toContain('passwordHash');
        expect(text).not.toContain('$argon2');
      }
    });
  });

  test('invalid setup input fails with the matching reason and keeps setup open', async () => {
    await withServer(async ({ app, base, origin, get, post }) => {
      const badName = await post('/api/setup', { username: 'x', password });
      expect(badName.status).toBe(400);
      expect(await badName.json()).toEqual({ error: 'usernameInvalid' });
      const badPassword = await post('/api/setup', { username: 'root', password: 'short' });
      expect(badPassword.status).toBe(400);
      expect(badPassword.headers.get('set-cookie')).toBeNull();
      expect(await badPassword.json()).toEqual({ error: 'passwordInvalid' });
      const badDisplay = await post('/api/setup', { username: 'root', password, displayName: 7 });
      expect(await badDisplay.json()).toEqual({ error: 'displayNameInvalid' });
      const notJson = await fetch(`${base}/api/setup`, {
        method: 'POST',
        body: 'username=root',
        headers: { origin, 'content-type': 'application/json' },
      });
      expect(notJson.status).toBe(400);
      expect(await notJson.json()).toEqual({ error: 'invalidRequest' });
      expect(await (await get('/api/setup')).json()).toEqual({ needed: true });
      expect(await app.users.findByUsername('root')).toBeUndefined();
    });
  });

  test('a closed instance answers setupClosed before validating or hashing', async () => {
    await withServer(async ({ app, post }) => {
      expect(
        await app.users.create({ username: 'someone', displayName: 'someone', passwordHash: null, isAdmin: false }, apiServerStart),
      ).not.toBe('usernameTaken');
      hashSpy = spyOn(Bun.password, 'hash');
      for (const body of [{ username: 'x', password: 'short' }, { username: 'root', password }, {}]) {
        const response = await post('/api/setup', body);
        expect(response.status).toBe(403);
        expect(response.headers.get('set-cookie')).toBeNull();
        expect(await response.json()).toEqual({ error: 'setupClosed' });
      }
      expect(hashSpy).toHaveBeenCalledTimes(0);
    });
  });
});

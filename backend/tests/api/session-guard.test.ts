import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { UserRecord } from '../../src/auth/auth-store';
import { newSessionToken } from '../../src/auth/session-token';
import type { ApiEnv } from '../../src/http/api-env';
import type { AppContext } from '../../src/http/app-context';
import { sessionGuard, signedInFailures } from '../../src/http/session-guard';
import { type ApiServer, withServer } from '../fixtures/api-server';
import { cookieParts } from '../fixtures/cookie-parts';
import { databaseAvailable } from '../fixtures/test-database';

const start = new Date('2026-12-01T00:00:00.000Z');
const clearedCookie = ['ft_session=', 'HttpOnly', 'Max-Age=0', 'Path=/', 'SameSite=Lax', 'Secure'];

function guardedRoutes(app: AppContext): Hono<ApiEnv> {
  return new Hono<ApiEnv>()
    .get('/plain', sessionGuard(app), (c) => c.json({ user: c.var.user.username, session: c.var.session.userId === c.var.user.id }))
    .get('/password', sessionGuard(app, { duringPasswordChange: true }), (c) => c.json({ user: c.var.user.username }))
    .get('/clears', sessionGuard(app, { clearsCookieWhenSignedOut: true }), (c) => c.json({ user: c.var.user.username }));
}

function withGuarded(run: (server: ApiServer) => Promise<void>): Promise<void> {
  return withServer(run, { testRoutes: guardedRoutes, clock: () => start });
}

async function seedUser(app: AppContext, username: string): Promise<UserRecord> {
  const user = await app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, start);
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function cookieFor(app: AppContext, user: UserRecord, at = start): Promise<string> {
  const { token, hash } = newSessionToken();
  await app.sessions.create(user.id, hash, at);
  return `ft_session=${token}`;
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: reason });
}

test('the signed-in failures are the reasons the session guard answers', () => {
  expect([...signedInFailures]).toEqual(['signInRequired', 'passwordChangeRequired']);
});

describe.skipIf(!databaseAvailable)('sessionGuard', () => {
  test('a live session reaches the handler with user and session', async () => {
    await withGuarded(async ({ app, get }) => {
      const cookie = await cookieFor(app, await seedUser(app, 'alice'));
      const response = await get('/api/test/plain', cookie);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ user: 'alice', session: true });
    });
  });

  test('missing, unknown, expired and disabled sessions answer 401 signInRequired without a cookie change', async () => {
    await withGuarded(async ({ app, sql, get }) => {
      const disabled = await seedUser(app, 'bob');
      const disabledCookie = await cookieFor(app, disabled);
      await sql`update users set disabled_at = now() where id = ${disabled.id}`;
      const expired = await cookieFor(app, await seedUser(app, 'carol'), new Date(start.getTime() - 8 * 86_400_000));
      for (const cookie of [undefined, `ft_session=${newSessionToken().token}`, disabledCookie, expired]) {
        const response = await get('/api/test/plain', cookie);
        expect(response.headers.get('set-cookie')).toBeNull();
        await expectFailure(response, 401, 'signInRequired');
      }
    });
  });

  test('clearsCookieWhenSignedOut clears the session cookie on 401', async () => {
    await withGuarded(async ({ get }) => {
      const response = await get('/api/test/clears', `ft_session=${newSessionToken().token}`);
      expect(cookieParts(response.headers.get('set-cookie'))).toEqual(clearedCookie);
      await expectFailure(response, 401, 'signInRequired');
    });
  });

  test('a must-change session reaches only duringPasswordChange routes', async () => {
    await withGuarded(async ({ app, get }) => {
      const user = await seedUser(app, 'alice');
      await app.users.setPassword(user.id, 'hash', true, start);
      const cookie = await cookieFor(app, user);
      await expectFailure(await get('/api/test/plain', cookie), 403, 'passwordChangeRequired');
      await expectFailure(await get('/api/test/clears', cookie), 403, 'passwordChangeRequired');
      const allowed = await get('/api/test/password', cookie);
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toEqual({ user: 'alice' });
    });
  });
});

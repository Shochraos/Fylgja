import { describe, expect, test } from 'bun:test';
import { newSessionToken } from '../src/auth/session-token';
import type { AppContext } from '../src/http/app-context';
import { jsonResponse } from '../src/http/json-response';
import { readJsonBody } from '../src/http/request-body';
import type { RouteSpec } from '../src/http/route-spec';
import { createRouteSpecRoutes } from '../src/http/route-spec-adapter';
import { createServerApp } from '../src/http/server-app';
import { type ApiServer, withServer } from './fixtures/api-server';
import { databaseAvailable } from './fixtures/test-database';

const start = new Date('2026-12-01T00:00:00.000Z');

const specs: readonly RouteSpec[] = [
  {
    method: 'GET',
    path: '/spec/public/:id',
    access: 'public',
    handler: async (ctx) => jsonResponse({ id: ctx.params.id, ip: ctx.clientIp, user: ctx.user?.username ?? null }),
  },
  {
    method: 'POST',
    path: '/spec/public',
    access: 'public',
    handler: async (ctx) => jsonResponse({ body: await readJsonBody(ctx.request) }),
  },
  { method: 'GET', path: '/spec/session', access: 'session', handler: async (ctx) => jsonResponse({ user: ctx.user?.username }) },
  {
    method: 'POST',
    path: '/spec/session',
    access: 'session',
    duringPasswordChange: true,
    clearsCookieWhenSignedOut: true,
    handler: async (ctx) => jsonResponse({ user: ctx.user?.username, session: ctx.session?.userId === ctx.user?.id }),
  },
  { method: 'GET', path: '/spec/admin', access: 'admin', handler: async () => jsonResponse({ admin: true }) },
];

interface Adapted {
  readonly server: ApiServer;
  readonly request: (path: string, init?: RequestInit) => Promise<Response>;
}

function withAdapter(run: (adapted: Adapted) => Promise<void>): Promise<void> {
  return withServer(
    async (server) => {
      const app = createServerApp(server.app, { testRoutes: createRouteSpecRoutes(server.app, specs), accessLog: () => undefined });
      const host = 'localhost:8080';
      await run({ server, request: async (path, init) => app.request(path, { ...init, headers: { host, ...init?.headers } }) });
    },
    { clock: () => start },
  );
}

async function cookieFor(app: AppContext, username: string, isAdmin = false, mustChange = false): Promise<string> {
  const user = await app.users.create({ username, displayName: username, passwordHash: null, isAdmin }, start);
  if (user === 'usernameTaken') throw new Error('taken');
  if (mustChange) await app.users.setPassword(user.id, 'hash', true, start);
  const { token, hash } = newSessionToken();
  await app.sessions.create(user.id, hash, start);
  return `ft_session=${token}`;
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: reason });
}

const json = { origin: 'http://localhost:8080', 'content-type': 'application/json' };

describe.skipIf(!databaseAvailable)('createRouteSpecRoutes', () => {
  test('a public spec gets params, client address and no user', async () => {
    await withAdapter(async ({ request }) => {
      expect(await (await request('/api/test/spec/public/abc-1')).json()).toEqual({ id: 'abc-1', ip: 'unknown', user: null });
    });
  });

  test('a write spec reads its JSON body after the guards', async () => {
    await withAdapter(async ({ request }) => {
      const response = await request('/api/test/spec/public', { method: 'POST', body: '{"a":1}', headers: json });
      expect(await response.json()).toEqual({ body: { a: 1 } });
    });
  });

  test('write specs keep origin before content type before body limit before session', async () => {
    await withAdapter(async ({ request }) => {
      const oversized = 'x'.repeat(65_537);
      const evil = { origin: 'http://evil.test', 'content-type': 'text/plain' };
      await expectFailure(
        await request('/api/test/spec/session', { method: 'POST', body: oversized, headers: evil }),
        403,
        'originRejected',
      );
      const plain = { ...json, 'content-type': 'text/plain' };
      await expectFailure(
        await request('/api/test/spec/session', { method: 'POST', body: oversized, headers: plain }),
        400,
        'invalidRequest',
      );
      await expectFailure(
        await request('/api/test/spec/session', { method: 'POST', body: oversized, headers: json }),
        400,
        'invalidRequest',
      );
      await expectFailure(await request('/api/test/spec/session', { method: 'POST', body: '{}', headers: json }), 401, 'signInRequired');
    });
  });

  test('session specs need a live session; clearsCookieWhenSignedOut clears it', async () => {
    await withAdapter(async ({ request }) => {
      const plain = await request('/api/test/spec/session');
      expect(plain.headers.get('set-cookie')).toBeNull();
      await expectFailure(plain, 401, 'signInRequired');
      const clearing = await request('/api/test/spec/session', { method: 'POST', body: '{}', headers: json });
      expect(clearing.headers.get('set-cookie')).toStartWith('ft_session=;');
    });
  });

  test('duringPasswordChange and admin access pass through to the guards', async () => {
    await withAdapter(async ({ server, request }) => {
      const changing = await cookieFor(server.app, 'alice', false, true);
      await expectFailure(await request('/api/test/spec/session', { headers: { cookie: changing } }), 403, 'passwordChangeRequired');
      const allowed = await request('/api/test/spec/session', { method: 'POST', body: '{}', headers: { ...json, cookie: changing } });
      expect(await allowed.json()).toEqual({ user: 'alice', session: true });
      const member = await cookieFor(server.app, 'bob');
      await expectFailure(await request('/api/test/spec/admin', { headers: { cookie: member } }), 403, 'adminRequired');
      const admin = await cookieFor(server.app, 'root', true);
      expect(await (await request('/api/test/spec/admin', { headers: { cookie: admin } })).json()).toEqual({ admin: true });
    });
  });

  test('the production route table is mounted', async () => {
    await withAdapter(async ({ server }) => {
      const app = createServerApp(server.app, { accessLog: () => undefined });
      expect(await (await app.request('/api/health')).json()).toEqual({ ok: true });
      const response = await app.request('/api/auth/me', { headers: { host: 'localhost:8080' } });
      expect(response.status).toBe(401);
    });
  });
});

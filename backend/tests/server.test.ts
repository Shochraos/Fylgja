import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { UserRecord } from '../src/auth/auth-store';
import { newSessionToken } from '../src/auth/session-token';
import { type AppContext, createAppContext } from '../src/http/app-context';
import { jsonResponse } from '../src/http/json-response';
import { readJsonBody } from '../src/http/request-body';
import type { RouteSpec } from '../src/http/route-spec';
import { startServer } from '../src/http/server';
import type { ServerSettings } from '../src/http/server-settings';
import { parseTrustedProxies } from '../src/http/trusted-proxy';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { newKey, withClient } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const start = new Date('2026-12-01T00:00:00.000Z');

const syntheticRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/test/public', access: 'public', handler: async (ctx) => jsonResponse({ ip: ctx.clientIp }) },
  {
    method: 'POST',
    path: '/api/test/public',
    access: 'public',
    handler: async (ctx) => {
      const body = await readJsonBody(ctx.request);
      return typeof body === 'string' ? jsonResponse({ error: body }, 400) : jsonResponse({ body });
    },
  },
  { method: 'GET', path: '/api/test/session', access: 'session', handler: async (ctx) => jsonResponse({ user: ctx.user?.username }) },
  {
    method: 'POST',
    path: '/api/test/session',
    access: 'session',
    duringPasswordChange: true,
    handler: async (ctx) => jsonResponse({ user: ctx.user?.username }),
  },
  { method: 'GET', path: '/api/test/admin', access: 'admin', handler: async () => jsonResponse({ admin: true }) },
  { method: 'GET', path: '/api/test/items/:id', access: 'session', handler: async (ctx) => jsonResponse({ id: ctx.params.id }) },
  {
    method: 'GET',
    path: '/api/test/throws',
    access: 'public',
    handler: async () => {
      throw new Error('SYNTHETIC_HANDLER_CANARY');
    },
  },
  {
    method: 'POST',
    path: '/api/test/throws',
    access: 'public',
    handler: async (ctx) => {
      throw new Error(`SYNTHETIC_HANDLER_CANARY ${await ctx.request.text()}`);
    },
  },
  { method: 'DELETE', path: '/api/test/empty', access: 'public', handler: async () => new Response(null, { status: 204 }) },
  { method: 'GET', path: '/api/test/empty', access: 'public', handler: async () => new Response(null, { status: 204 }) },
];

async function capturedStderr(run: () => Promise<void>): Promise<string> {
  const original = process.stderr.write;
  let captured = '';
  process.stderr.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    await run();
  } finally {
    process.stderr.write = original;
  }
  return captured;
}

interface Harness {
  readonly app: AppContext;
  readonly sql: SQL;
  readonly base: string;
  readonly origin: string;
}

async function withServer(
  run: (harness: Harness) => Promise<void>,
  overrides: Partial<Pick<ServerSettings, 'publicUrl' | 'trustedProxies'>> = {},
): Promise<void> {
  await withTestDatabase(async (url) => {
    const db = openDatabase(url);
    const settings: ServerSettings = {
      databaseUrl: url,
      sessionKey: await newKey(),
      publicUrl: undefined,
      trustedProxies: [],
      port: 0,
      ...overrides,
    };
    const app = createAppContext(db, settings, () => start);
    const server = startServer(app, { port: 0, hostname: '127.0.0.1', routes: syntheticRoutes });
    const base = `http://127.0.0.1:${server.port}`;
    try {
      await withClient(url, (sql) => run({ app, sql, base, origin: base }));
    } finally {
      await server.stop(true);
      await closeDatabase(db);
    }
  });
}

async function seedUser(app: AppContext, username: string, isAdmin = false): Promise<UserRecord> {
  const user = await app.users.create({ username, displayName: username, passwordHash: null, isAdmin }, start);
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function cookieFor(app: AppContext, user: UserRecord): Promise<string> {
  const { token, hash } = newSessionToken();
  await app.sessions.create(user.id, hash, start);
  return `ft_session=${token}`;
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ error: reason });
}

describe.skipIf(!databaseAvailable)('startServer guards', () => {
  test('serves a public route and route params', async () => {
    await withServer(async ({ app, base }) => {
      const response = await fetch(`${base}/api/test/public`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ ip: '127.0.0.1' });
      const cookie = await cookieFor(app, await seedUser(app, 'alice'));
      const item = await fetch(`${base}/api/test/items/abc-1`, { headers: { cookie } });
      expect(await item.json()).toEqual({ id: 'abc-1' });
    });
  });

  test('a session route without a cookie answers 401 signInRequired', async () => {
    await withServer(async ({ base }) => {
      await expectFailure(await fetch(`${base}/api/test/session`), 401, 'signInRequired');
      await expectFailure(await fetch(`${base}/api/test/admin`), 401, 'signInRequired');
    });
  });

  test('expired, disabled-user and unknown cookies answer 401', async () => {
    await withServer(async ({ app, sql, base }) => {
      const unknown = `ft_session=${newSessionToken().token}`;
      await expectFailure(await fetch(`${base}/api/test/session`, { headers: { cookie: unknown } }), 401, 'signInRequired');
      const disabled = await seedUser(app, 'bob');
      const disabledCookie = await cookieFor(app, disabled);
      await sql`update users set disabled_at = now() where id = ${disabled.id}`;
      await expectFailure(await fetch(`${base}/api/test/session`, { headers: { cookie: disabledCookie } }), 401, 'signInRequired');
      const expired = await seedUser(app, 'carol');
      const { token, hash } = newSessionToken();
      await app.sessions.create(expired.id, hash, new Date(start.getTime() - 8 * 86_400_000));
      await expectFailure(await fetch(`${base}/api/test/session`, { headers: { cookie: `ft_session=${token}` } }), 401, 'signInRequired');
    });
  });

  test('a must-change session reaches only duringPasswordChange routes', async () => {
    await withServer(async ({ app, base, origin }) => {
      const user = await seedUser(app, 'alice');
      await app.users.setPassword(user.id, 'hash', true, start);
      const cookie = await cookieFor(app, user);
      await expectFailure(await fetch(`${base}/api/test/session`, { headers: { cookie } }), 403, 'passwordChangeRequired');
      const allowed = await fetch(`${base}/api/test/session`, {
        method: 'POST',
        headers: { cookie, origin, 'content-type': 'application/json' },
      });
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toEqual({ user: 'alice' });
    });
  });

  test('a non-admin gets 403 adminRequired on an admin route', async () => {
    await withServer(async ({ app, base }) => {
      const member = await cookieFor(app, await seedUser(app, 'alice'));
      await expectFailure(await fetch(`${base}/api/test/admin`, { headers: { cookie: member } }), 403, 'adminRequired');
      const admin = await cookieFor(app, await seedUser(app, 'root', true));
      expect((await fetch(`${base}/api/test/admin`, { headers: { cookie: admin } })).status).toBe(200);
    });
  });

  test('a thrown handler logs only the route, never request data', async () => {
    await withServer(async ({ base, origin }) => {
      const canary = 'SYNTHETIC_REQUEST_CANARY';
      const stderr = await capturedStderr(async () => {
        const headers = { origin, 'content-type': 'application/json', cookie: `ft_session=${canary}`, 'x-note': canary };
        const posted = await fetch(`${base}/api/test/throws?q=${canary}`, { method: 'POST', body: `{"p":"${canary}"}`, headers });
        await expectFailure(posted, 500, 'internalError');
        const got = await fetch(`${base}/api/test/throws?q=${canary}`, { headers: { cookie: `ft_session=${canary}`, 'x-note': canary } });
        await expectFailure(got, 500, 'internalError');
      });
      expect(stderr).toBe('Request failed: POST /api/test/throws\nRequest failed: GET /api/test/throws\n');
      expect(stderr.includes(canary)).toBe(false);
      expect(stderr.includes('SYNTHETIC_HANDLER_CANARY')).toBe(false);
    });
  });

  test('every write needs a JSON content type, even without a body', async () => {
    await withServer(async ({ base, origin }) => {
      await expectFailure(await fetch(`${base}/api/test/empty`, { method: 'DELETE', headers: { origin } }), 400, 'invalidRequest');
      const plain = { origin, 'content-type': 'text/plain' };
      await expectFailure(await fetch(`${base}/api/test/empty`, { method: 'DELETE', headers: plain }), 400, 'invalidRequest');
      const json = { origin, 'content-type': 'application/json' };
      const reached = await fetch(`${base}/api/test/empty`, { method: 'DELETE', headers: json });
      expect(reached.status).toBe(204);
    });
  });

  test('handler responses get cache-control no-store', async () => {
    await withServer(async ({ base, origin }) => {
      const got = await fetch(`${base}/api/test/empty`);
      expect(got.status).toBe(204);
      expect(got.headers.get('cache-control')).toBe('no-store');
      const deleted = await fetch(`${base}/api/test/empty`, { method: 'DELETE', headers: { origin, 'content-type': 'application/json' } });
      expect(deleted.status).toBe(204);
      expect(deleted.headers.get('cache-control')).toBe('no-store');
    });
  });

  test('a thrown handler error gives 500 internalError', async () => {
    await withServer(async ({ base }) => {
      const response = await fetch(`${base}/api/test/throws`);
      const text = await response.text();
      expect(response.status).toBe(500);
      expect(text).toBe('{"error":"internalError"}');
      expect(response.headers.get('cache-control')).toBe('no-store');
    });
  });

  test('a non-GET request needs an allowed origin', async () => {
    await withServer(async ({ base, origin }) => {
      const body = '{}';
      const json = { 'content-type': 'application/json' };
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'POST', body, headers: json }), 403, 'originRejected');
      const evil = { ...json, origin: 'http://evil.test' };
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'POST', body, headers: evil }), 403, 'originRejected');
      const ok = await fetch(`${base}/api/test/public`, { method: 'POST', body, headers: { ...json, origin } });
      expect(ok.status).toBe(200);
    });
  });

  test('a public URL mismatch is refused', async () => {
    await withServer(
      async ({ base, origin }) => {
        const headers = { 'content-type': 'application/json' };
        await expectFailure(
          await fetch(`${base}/api/test/public`, { method: 'POST', body: '{}', headers: { ...headers, origin } }),
          403,
          'originRejected',
        );
        const ok = await fetch(`${base}/api/test/public`, {
          method: 'POST',
          body: '{}',
          headers: { ...headers, origin: 'https://money.example.org' },
        });
        expect(ok.status).toBe(200);
      },
      { publicUrl: new URL('https://money.example.org') },
    );
  });

  test('POST with text/plain or 64 KiB + 1 answers 400 invalidRequest', async () => {
    await withServer(async ({ base, origin }) => {
      const plain = await fetch(`${base}/api/test/public`, {
        method: 'POST',
        body: '{}',
        headers: { origin, 'content-type': 'text/plain' },
      });
      await expectFailure(plain, 400, 'invalidRequest');
      const big = `{"a":"${'x'.repeat(65_536 - 7)}"}`;
      const tooLarge = await fetch(`${base}/api/test/public`, {
        method: 'POST',
        body: big,
        headers: { origin, 'content-type': 'application/json' },
      });
      await expectFailure(tooLarge, 400, 'invalidRequest');
    });
  });

  test('a forwarded header from an untrusted peer is ignored', async () => {
    await withServer(async ({ base }) => {
      const response = await fetch(`${base}/api/test/public`, { headers: { 'x-forwarded-for': '198.51.100.7' } });
      expect(await response.json()).toEqual({ ip: '127.0.0.1' });
    });
  });

  test('right-most untrusted forwarded entry wins behind a trusted proxy', async () => {
    const trustedProxies = parseTrustedProxies('127.0.0.1, 10.0.0.0/8');
    if (trustedProxies === undefined) throw new Error('invalid');
    await withServer(
      async ({ base }) => {
        const response = await fetch(`${base}/api/test/public`, { headers: { 'x-forwarded-for': '203.0.113.1, 198.51.100.7, 10.2.3.4' } });
        expect(await response.json()).toEqual({ ip: '198.51.100.7' });
      },
      { trustedProxies },
    );
  });

  test('unknown paths answer 404 notFound and unknown methods 405 methodNotAllowed', async () => {
    await withServer(async ({ base, origin }) => {
      await expectFailure(await fetch(`${base}/api/x`), 404, 'notFound');
      await expectFailure(await fetch(`${base}/elsewhere`), 404, 'notFound');
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'DELETE', headers: { origin } }), 405, 'methodNotAllowed');
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'PATCH', headers: { origin } }), 405, 'methodNotAllowed');
      await expectFailure(await fetch(`${base}/api/test/admin`, { method: 'PUT', headers: { origin } }), 405, 'methodNotAllowed');
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'OPTIONS', headers: { origin } }), 405, 'methodNotAllowed');
      const head = await fetch(`${base}/api/test/public`, { method: 'HEAD' });
      expect(head.status).toBe(405);
      expect(head.headers.get('content-type')).toBe('application/json; charset=utf-8');
      expect(head.headers.get('cache-control')).toBe('no-store');
    });
  });
});

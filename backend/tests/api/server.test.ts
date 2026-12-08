import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { UserRecord } from '../../src/auth/auth-store';
import { newSessionToken } from '../../src/auth/session-token';
import { adminGuard } from '../../src/http/admin-guard';
import type { ApiEnv } from '../../src/http/api-env';
import type { AppContext } from '../../src/http/app-context';
import { readJsonBody } from '../../src/http/request-body';
import type { ServerSettings } from '../../src/http/server-settings';
import { sessionGuard } from '../../src/http/session-guard';
import { parseTrustedProxies } from '../../src/http/trusted-proxy';
import { writeGuards } from '../../src/http/write-guards';
import { type ApiServer, withServer } from '../fixtures/api-server';
import { databaseAvailable } from '../fixtures/test-database';

const start = new Date('2026-12-01T00:00:00.000Z');
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

function syntheticRoutes(app: AppContext): Hono<ApiEnv> {
  const writes = writeGuards(app.settings.publicUrl);
  return new Hono<ApiEnv>()
    .get('/public', (c) => c.json({ ip: c.var.clientIp }))
    .post('/public', writes, async (c) => {
      const body = await readJsonBody(c.req.raw);
      return typeof body === 'string' ? c.json({ error: body }, 400) : c.json({ body });
    })
    .get('/session', sessionGuard(app), (c) => c.json({ user: c.var.user.username }))
    .post('/session', writes, sessionGuard(app, { duringPasswordChange: true }), (c) => c.json({ user: c.var.user.username }))
    .get('/admin', sessionGuard(app), adminGuard, (c) => c.json({ admin: true }))
    .get('/items/:id', sessionGuard(app), (c) => c.json({ id: c.req.param('id') }))
    .get('/throws', () => {
      throw new Error('SYNTHETIC_HANDLER_CANARY');
    })
    .post('/throws', writes, async (c) => {
      throw new Error(`SYNTHETIC_HANDLER_CANARY ${await c.req.text()}`);
    })
    .get('/throws-value', () => {
      throw 'SYNTHETIC_VALUE_CANARY';
    })
    .delete('/empty', writes, () => new Response(null, { status: 204 }))
    .get('/empty', () => new Response(null, { status: 204 }));
}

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

function withGuardServer(
  run: (server: ApiServer) => Promise<void>,
  settings: Partial<Pick<ServerSettings, 'publicUrl' | 'trustedProxies'>> = {},
): Promise<void> {
  return withServer(run, { testRoutes: syntheticRoutes, clock: () => start, settings });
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
  expect(response.headers.get('content-type')?.split(';')[0]).toBe('application/json');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ error: reason });
}

describe.skipIf(!databaseAvailable)('startServer guards', () => {
  test('serves a public route and route params', async () => {
    await withGuardServer(async ({ app, base }) => {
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
    await withGuardServer(async ({ base }) => {
      await expectFailure(await fetch(`${base}/api/test/session`), 401, 'signInRequired');
      await expectFailure(await fetch(`${base}/api/test/admin`), 401, 'signInRequired');
    });
  });

  test('expired, disabled-user and unknown cookies answer 401', async () => {
    await withGuardServer(async ({ app, sql, base }) => {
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
    await withGuardServer(async ({ app, base, origin }) => {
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
    await withGuardServer(async ({ app, base }) => {
      const member = await cookieFor(app, await seedUser(app, 'alice'));
      await expectFailure(await fetch(`${base}/api/test/admin`, { headers: { cookie: member } }), 403, 'adminRequired');
      const admin = await cookieFor(app, await seedUser(app, 'root', true));
      expect((await fetch(`${base}/api/test/admin`, { headers: { cookie: admin } })).status).toBe(200);
    });
  });

  test('a thrown handler logs only the route, never request data', async () => {
    await withGuardServer(async ({ base, origin }) => {
      const canary = 'SYNTHETIC_REQUEST_CANARY';
      const stderr = await capturedStderr(async () => {
        const headers = { origin, 'content-type': 'application/json', cookie: `ft_session=${canary}`, 'x-note': canary };
        const posted = await fetch(`${base}/api/test/throws?q=${canary}`, { method: 'POST', body: `{"p":"${canary}"}`, headers });
        await expectFailure(posted, 500, 'internalError');
        const got = await fetch(`${base}/api/test/throws?q=${canary}`, { headers: { cookie: `ft_session=${canary}`, 'x-note': canary } });
        await expectFailure(got, 500, 'internalError');
      });
      expect(stderr).toMatch(
        new RegExp(`^Request failed: POST /api/test/throws ${uuid}\\nRequest failed: GET /api/test/throws ${uuid}\\n$`),
      );
      expect(stderr.includes(canary)).toBe(false);
      expect(stderr.includes('SYNTHETIC_HANDLER_CANARY')).toBe(false);
    });
  });

  test('every write needs a JSON content type, even without a body', async () => {
    await withGuardServer(async ({ base, origin }) => {
      await expectFailure(await fetch(`${base}/api/test/empty`, { method: 'DELETE', headers: { origin } }), 400, 'invalidRequest');
      const plain = { origin, 'content-type': 'text/plain' };
      await expectFailure(await fetch(`${base}/api/test/empty`, { method: 'DELETE', headers: plain }), 400, 'invalidRequest');
      const json = { origin, 'content-type': 'application/json' };
      const reached = await fetch(`${base}/api/test/empty`, { method: 'DELETE', headers: json });
      expect(reached.status).toBe(204);
    });
  });

  test('handler responses get cache-control no-store', async () => {
    await withGuardServer(async ({ base, origin }) => {
      const got = await fetch(`${base}/api/test/empty`);
      expect(got.status).toBe(204);
      expect(got.headers.get('cache-control')).toBe('no-store');
      const deleted = await fetch(`${base}/api/test/empty`, { method: 'DELETE', headers: { origin, 'content-type': 'application/json' } });
      expect(deleted.status).toBe(204);
      expect(deleted.headers.get('cache-control')).toBe('no-store');
    });
  });

  test('a thrown handler error gives 500 internalError', async () => {
    await withGuardServer(async ({ base }) => {
      const response = await fetch(`${base}/api/test/throws`);
      const text = await response.text();
      expect(response.status).toBe(500);
      expect(text).toBe('{"error":"internalError"}');
      expect(response.headers.get('cache-control')).toBe('no-store');
    });
  });

  test('a thrown non-Error value gets the fallback 500 with the static app headers and no request ID', async () => {
    await withGuardServer(async ({ base }) => {
      const health = await fetch(`${base}/api/health`);
      const response = await fetch(`${base}/api/test/throws-value`);
      expect(response.status).toBe(500);
      expect(await response.text()).toBe('{"error":"internalError"}');
      const varying = ['x-request-id', 'date', 'content-length'];
      const fixed = (answer: Response): Record<string, unknown> =>
        Object.fromEntries(Object.entries(answer.headers.toJSON()).filter(([name]) => !varying.includes(name)));
      expect(Object.keys(fixed(health)).length).toBeGreaterThanOrEqual(13);
      expect(fixed(response)).toEqual(fixed(health));
      expect(response.headers.get('x-request-id')).toBeNull();
    });
  });

  test('a non-GET request needs an allowed origin', async () => {
    await withGuardServer(async ({ base, origin }) => {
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
    await withGuardServer(
      async ({ base }) => {
        const headers = { 'content-type': 'application/json' };
        await expectFailure(
          await fetch(`${base}/api/test/public`, { method: 'POST', body: '{}', headers: { ...headers, origin: base } }),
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
    await withGuardServer(async ({ base, origin }) => {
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

  test('the origin is checked before the content type', async () => {
    await withGuardServer(async ({ base }) => {
      const headers = { origin: 'http://evil.test', 'content-type': 'text/plain' };
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'POST', body: '{}', headers }), 403, 'originRejected');
    });
  });

  test('the content type is checked before the session', async () => {
    await withGuardServer(async ({ base, origin }) => {
      const headers = { origin, 'content-type': 'text/plain' };
      await expectFailure(await fetch(`${base}/api/test/session`, { method: 'POST', body: '{}', headers }), 400, 'invalidRequest');
    });
  });

  test('a forwarded header from an untrusted peer is ignored', async () => {
    await withGuardServer(async ({ base }) => {
      const response = await fetch(`${base}/api/test/public`, { headers: { 'x-forwarded-for': '198.51.100.7' } });
      expect(await response.json()).toEqual({ ip: '127.0.0.1' });
    });
  });

  test('right-most untrusted forwarded entry wins behind a trusted proxy', async () => {
    const trustedProxies = parseTrustedProxies('127.0.0.1, 10.0.0.0/8');
    if (trustedProxies === undefined) throw new Error('invalid');
    await withGuardServer(
      async ({ base }) => {
        const response = await fetch(`${base}/api/test/public`, { headers: { 'x-forwarded-for': '203.0.113.1, 198.51.100.7, 10.2.3.4' } });
        expect(await response.json()).toEqual({ ip: '198.51.100.7' });
      },
      { trustedProxies },
    );
  });

  test('unknown paths answer 404 notFound and unknown methods 405 methodNotAllowed', async () => {
    await withGuardServer(async ({ base, origin }) => {
      await expectFailure(await fetch(`${base}/api/x`), 404, 'notFound');
      await expectFailure(await fetch(`${base}/elsewhere`), 404, 'notFound');
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'DELETE', headers: { origin } }), 405, 'methodNotAllowed');
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'PATCH', headers: { origin } }), 405, 'methodNotAllowed');
      await expectFailure(await fetch(`${base}/api/test/admin`, { method: 'PUT', headers: { origin } }), 405, 'methodNotAllowed');
      await expectFailure(await fetch(`${base}/api/test/public`, { method: 'OPTIONS', headers: { origin } }), 405, 'methodNotAllowed');
    });
  });

  test('HEAD on a GET route answers like GET without a body', async () => {
    await withGuardServer(async ({ app, base }) => {
      const got = await fetch(`${base}/api/test/public`);
      const head = await fetch(`${base}/api/test/public`, { method: 'HEAD' });
      expect(head.status).toBe(got.status);
      expect(head.headers.get('content-type')).toBe(got.headers.get('content-type'));
      expect(head.headers.get('cache-control')).toBe('no-store');
      expect(await head.text()).toBe('');
      const signedOut = await fetch(`${base}/api/test/session`, { method: 'HEAD' });
      expect(signedOut.status).toBe(401);
      expect(signedOut.headers.get('content-type')?.split(';')[0]).toBe('application/json');
      expect(await signedOut.text()).toBe('');
      const cookie = await cookieFor(app, await seedUser(app, 'alice'));
      const signedIn = await fetch(`${base}/api/test/session`, { method: 'HEAD', headers: { cookie } });
      expect(signedIn.status).toBe(200);
      expect(await signedIn.text()).toBe('');
    });
  });

  test('a cross-origin write is refused before content type, body limit and session', async () => {
    await withGuardServer(async ({ base }) => {
      const oversized = 'x'.repeat(65_537);
      const headers = { origin: 'http://evil.test', 'content-type': 'text/plain' };
      await expectFailure(await fetch(`${base}/api/test/session`, { method: 'POST', body: oversized, headers }), 403, 'originRejected');
      const json = { origin: 'http://evil.test', 'content-type': 'application/json' };
      await expectFailure(
        await fetch(`${base}/api/test/session`, { method: 'POST', body: oversized, headers: json }),
        403,
        'originRejected',
      );
    });
  });

  test('the content type is checked before the body limit, the body limit before the session', async () => {
    await withGuardServer(async ({ base, origin }) => {
      const oversized = 'x'.repeat(65_537);
      const plain = { origin, 'content-type': 'text/plain' };
      await expectFailure(
        await fetch(`${base}/api/test/session`, { method: 'POST', body: oversized, headers: plain }),
        400,
        'invalidRequest',
      );
      const json = { origin, 'content-type': 'application/json' };
      await expectFailure(
        await fetch(`${base}/api/test/session`, { method: 'POST', body: oversized, headers: json }),
        400,
        'invalidRequest',
      );
      await expectFailure(await fetch(`${base}/api/test/session`, { method: 'POST', body: '{}', headers: json }), 401, 'signInRequired');
    });
  });

  test('an unknown path or wrong method answers 404/405 before any guard', async () => {
    await withGuardServer(async ({ base }) => {
      const hostile = { origin: 'http://evil.test', 'content-type': 'text/plain' };
      const oversized = 'x'.repeat(65_537);
      await expectFailure(await fetch(`${base}/api/test/nothing`, { method: 'POST', body: oversized, headers: hostile }), 404, 'notFound');
      await expectFailure(
        await fetch(`${base}/api/test/admin`, { method: 'POST', body: oversized, headers: hostile }),
        405,
        'methodNotAllowed',
      );
      await expectFailure(
        await fetch(`${base}/api/test/session`, { method: 'PUT', body: oversized, headers: hostile }),
        405,
        'methodNotAllowed',
      );
    });
  });
});

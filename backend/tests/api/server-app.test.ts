import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { ApiEnv } from '../../src/http/api-env';
import type { AppContext } from '../../src/http/app-context';
import { createServerApp } from '../../src/http/server-app';
import { sessionGuard } from '../../src/http/session-guard';
import { writeGuards } from '../../src/http/write-guards';
import { withAppContext } from '../fixtures/api-server';
import { databaseAvailable } from '../fixtures/test-database';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const canary = 'SERVER_APP_CANARY';

const securityHeaders = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'strict-transport-security': 'max-age=15552000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
};

function testRoutes(app: AppContext): Hono<ApiEnv> {
  return new Hono<ApiEnv>()
    .get('/ok', (c) => c.json({ ok: true }))
    .get('/raw', () => new Response('raw', { headers: { 'cache-control': 'max-age=60', 'x-powered-by': 'synthetic' } }))
    .get('/session', sessionGuard(app), (c) => c.json({ user: c.var.user.username }))
    .post('/items/:id', writeGuards(app.settings.publicUrl), async (c) => c.json({ size: (await c.req.text()).length }))
    .get('/throws', () => {
      throw new Error(canary);
    });
}

interface Served {
  readonly request: (path: string, init?: RequestInit) => Promise<Response>;
  readonly lines: readonly string[];
}

function withApp(run: (served: Served) => Promise<void>): Promise<void> {
  return withAppContext(async (app) => {
    const lines: string[] = [];
    const server = createServerApp(app, { testRoutes: testRoutes(app), accessLog: (line) => lines.push(line) });
    await run({
      request: async (path, init) => server.request(path, { ...init, headers: { host: 'localhost:8080', ...init?.headers } }),
      lines,
    });
  });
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

function expectGlobalHeaders(response: Response): void {
  for (const [name, value] of Object.entries(securityHeaders)) expect(`${name}: ${response.headers.get(name)}`).toBe(`${name}: ${value}`);
  expect(response.headers.get('x-powered-by')).toBeNull();
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-request-id')).toMatch(new RegExp(`^${uuid}$`));
}

describe.skipIf(!databaseAvailable)('createServerApp', () => {
  test('security headers, request ID and no-store on success, 4xx, 404, 405 and 500', async () => {
    await withApp(async ({ request }) => {
      const answers: [string, RequestInit, number][] = [
        ['/api/test/ok', {}, 200],
        ['/api/test/raw', {}, 200],
        ['/api/health', {}, 200],
        ['/api/test/session', {}, 401],
        ['/api/test/items/1', { method: 'POST', body: '{}' }, 403],
        ['/api/nothing', {}, 404],
        ['/elsewhere', {}, 404],
        ['/', {}, 404],
        ['/api/health', { method: 'DELETE' }, 405],
        ['/api/health', { method: 'OPTIONS' }, 405],
        ['/api/test/throws', {}, 500],
      ];
      await capturedStderr(async () => {
        for (const [path, init, status] of answers) {
          const response = await request(path, init);
          expect(`${init.method ?? 'GET'} ${path} ${response.status}`).toBe(`${init.method ?? 'GET'} ${path} ${status}`);
          expectGlobalHeaders(response);
        }
      });
    });
  });

  test('a failing access-log writer keeps the response and its global headers', async () => {
    await withAppContext(async (app) => {
      const failing = () => {
        throw new Error(canary);
      };
      const server = createServerApp(app, { testRoutes: testRoutes(app), accessLog: failing });
      const responses: Response[] = [];
      const stderr = await capturedStderr(async () => {
        for (const path of ['/api/test/ok', '/api/nothing', '/api/test/session']) {
          responses.push(await server.request(path, { headers: { host: 'localhost:8080' } }));
        }
      });
      expect(responses.map((response) => response.status)).toEqual([200, 404, 401]);
      for (const response of responses) expectGlobalHeaders(response);
      expect(await Promise.all(responses.map((response) => response.json()))).toEqual([
        { ok: true },
        { error: 'notFound' },
        { error: 'signInRequired' },
      ]);
      expect(stderr.includes(canary)).toBe(false);
    });
  });

  test('every response gets a fresh request ID and a client value is ignored', async () => {
    await withApp(async ({ request }) => {
      const ids = new Set<string>();
      for (let index = 0; index < 3; index += 1) {
        const response = await request('/api/health', { headers: { 'x-request-id': 'client-chosen-id' } });
        ids.add(response.headers.get('x-request-id') ?? '');
      }
      expect(ids.size).toBe(3);
      expect(ids.has('client-chosen-id')).toBe(false);
    });
  });

  test('unknown paths answer 404 notFound inside and outside /api', async () => {
    await withApp(async ({ request }) => {
      for (const path of ['/api/nothing', '/elsewhere', '/']) {
        const response = await request(path);
        expect(response.headers.get('content-type')?.split(';')[0]).toBe('application/json');
        expect(await response.json()).toEqual({ error: 'notFound' });
      }
    });
  });

  test('OPTIONS and unregistered methods answer 405 methodNotAllowed', async () => {
    await withApp(async ({ request }) => {
      for (const method of ['OPTIONS', 'PATCH', 'PUT', 'DELETE']) {
        const response = await request('/api/test/ok', { method });
        expect(response.status).toBe(405);
        expect(await response.json()).toEqual({ error: 'methodNotAllowed' });
      }
    });
  });

  test('HEAD on a GET route answers like GET without a body', async () => {
    await withApp(async ({ request }) => {
      const got = await request('/api/health');
      const head = await request('/api/health', { method: 'HEAD' });
      expect(head.status).toBe(got.status);
      expect(head.headers.get('content-type')).toBe(got.headers.get('content-type'));
      expectGlobalHeaders(head);
      expect(await head.text()).toBe('');
      const signedOut = await request('/api/test/session', { method: 'HEAD' });
      expect(signedOut.status).toBe(401);
      expect(await signedOut.text()).toBe('');
    });
  });

  test('a body of 64 KiB + 1 answers 400 invalidRequest', async () => {
    await withApp(async ({ request }) => {
      const headers = { origin: 'http://localhost:8080', 'content-type': 'application/json' };
      const exact = await request('/api/test/items/1', { method: 'POST', body: 'x'.repeat(65_536), headers });
      expect(await exact.json()).toEqual({ size: 65_536 });
      const tooLarge = await request('/api/test/items/1', { method: 'POST', body: 'x'.repeat(65_537), headers });
      expect(tooLarge.status).toBe(400);
      expect(await tooLarge.json()).toEqual({ error: 'invalidRequest' });
    });
  });

  test('a thrown handler logs method, route pattern and request ID only', async () => {
    await withApp(async ({ request }) => {
      let response = new Response();
      const stderr = await capturedStderr(async () => {
        response = await request(`/api/test/throws?q=${canary}`, { headers: { cookie: `ft_session=${canary}`, 'x-note': canary } });
      });
      expect(response.status).toBe(500);
      expect(await response.text()).toBe('{"error":"internalError"}');
      expect(stderr).toBe(`Request failed: GET /api/test/throws ${response.headers.get('x-request-id')}\n`);
    });
  });

  test('the access log has one line per request with the route pattern and no request data', async () => {
    await withApp(async ({ request, lines }) => {
      const headers = {
        origin: 'http://localhost:8080',
        'content-type': 'application/json',
        cookie: `ft_session=${canary}`,
        'x-note': canary,
      };
      const posted = await request(`/api/test/items/${canary}?code=${canary}`, { method: 'POST', body: `{"p":"${canary}"}`, headers });
      const missing = await request(`/api/${canary}?code=${canary}`, { headers: { 'x-request-id': canary } });
      expect(lines).toEqual([
        `POST /api/test/items/:id 200 ${lines[0]?.split(' ')[3]} ${posted.headers.get('x-request-id')}\n`,
        `GET - 404 ${lines[1]?.split(' ')[3]} ${missing.headers.get('x-request-id')}\n`,
      ]);
      for (const line of lines) expect(line).toMatch(new RegExp(`^(GET|POST) \\S+ \\d{3} \\d+ms ${uuid}\\n$`));
      expect(lines.join('').includes(canary)).toBe(false);
    });
  });
});

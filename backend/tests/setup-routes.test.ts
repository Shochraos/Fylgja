import { describe, expect, test } from 'bun:test';
import { type AppContext, createAppContext } from '../src/http/app-context';
import { routeSpecs } from '../src/http/route-table';
import { startServer } from '../src/http/server';
import { setupRoutes } from '../src/http/setup-routes';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { newKey } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const start = new Date('2026-12-04T10:00:00.000Z');
const password = 'correct horse battery';

interface Harness {
  readonly app: AppContext;
  readonly base: string;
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
      await run({ app, base, texts, post, get });
    } finally {
      await server.stop(true);
      await closeDatabase(db);
    }
  });
}

function sessionCookieOf(response: Response): string {
  const header = response.headers.get('set-cookie') ?? '';
  return header.split(';')[0] ?? '';
}

test('declares the setup routes as public', () => {
  expect(setupRoutes.map((spec) => `${spec.access} ${spec.method} ${spec.path}`)).toEqual([
    'public GET /api/setup',
    'public POST /api/setup',
  ]);
  const listed = routeSpecs().map((spec) => `${spec.method} ${spec.path}`);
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
      });
      const cookie = sessionCookieOf(created);
      expect(cookie).toMatch(/^ft_session=[A-Za-z0-9_-]{43}$/);
      const me = await get('/api/auth/me', cookie);
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual({ user: body.user });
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
    await withServer(async ({ app, base, get, post }) => {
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
        headers: { origin: base, 'content-type': 'application/json' },
      });
      expect(notJson.status).toBe(400);
      expect(await notJson.json()).toEqual({ error: 'invalidRequest' });
      expect(await (await get('/api/setup')).json()).toEqual({ needed: true });
      expect(await app.users.findByUsername('root')).toBeUndefined();
    });
  });
});

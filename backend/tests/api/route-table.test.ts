import { describe, expect, test } from 'bun:test';
import { inspectRoutes } from 'hono/dev';
import { newSessionToken } from '../../src/auth/session-token';
import { createApi } from '../../src/http/api';
import { publicRoutes, servedRoutes, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart } from '../fixtures/api-server';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const sampleId = '00000000-0000-4000-8000-000000000001';

function call(server: ApiServer, route: string, cookie?: string): Promise<Response> {
  const [method = '', template = ''] = route.split(' ');
  const path = template.replaceAll(/:[A-Za-z]+/g, sampleId);
  const headers: Record<string, string> = method === 'GET' ? {} : { origin: server.origin, 'content-type': 'application/json' };
  if (cookie !== undefined) headers.cookie = cookie;
  return fetch(`${server.base}${path}`, { method, redirect: 'manual', headers, ...(method === 'GET' ? {} : { body: '{}' }) });
}

function write(server: ApiServer, route: string, headers: Record<string, string>): Promise<Response> {
  const [method = '', template = ''] = route.split(' ');
  return fetch(`${server.base}${template.replaceAll(/:[A-Za-z]+/g, sampleId)}`, { method, redirect: 'manual', headers, body: '{}' });
}

async function freshSession(server: ApiServer, userId: string): Promise<string> {
  const { token, hash } = newSessionToken();
  await server.app.sessions.create(userId, hash, apiServerStart);
  return `fylgja_session=${token}`;
}

test('every R19 public route is served', async () => {
  const served = await servedRoutes();
  expect(publicRoutes.filter((route) => !served.includes(route))).toEqual([]);
});

test('every served method and path has exactly one final handler', async () => {
  const served = await servedRoutes();
  await withOfflineContext((context) => {
    const counts = new Map<string, number>();
    for (const route of inspectRoutes(createApi(context)).filter((entry) => entry.method !== 'ALL' && !entry.isMiddleware)) {
      const key = `${route.method} ${route.path}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect([...counts].filter(([, count]) => count !== 1)).toEqual([]);
    expect([...counts.keys()].sort()).toEqual([...served].sort());
  });
});

describe.skipIf(!databaseAvailable)('route table', () => {
  const shared = sharedServer();

  test('without a cookie, exactly the routes outside the R19 list answer 401 signInRequired', async () => {
    const server = shared();
    const served = await servedRoutes();
    expect(served.length).toBeGreaterThan(publicRoutes.length);
    for (const route of served) {
      const response = await call(server, route);
      const text = await response.text();
      if (publicRoutes.includes(route)) {
        expect(`${route} ${text}`).not.toBe(`${route} {"error":"signInRequired"}`);
      } else {
        expect(`${route} ${response.status}`).toBe(`${route} 401`);
        expect(JSON.parse(text)).toEqual({ error: 'signInRequired' });
      }
    }
  });

  test('without a cookie, every write refuses a foreign Origin with 403 and a text/plain body with 400', async () => {
    const server = shared();
    const writes = (await servedRoutes()).filter((route) => !route.startsWith('GET '));
    expect(writes.length).toBeGreaterThanOrEqual(13);
    const answers: string[] = [];
    for (const route of writes) {
      const foreign = await write(server, route, { origin: 'http://evil.test', 'content-type': 'application/json' });
      const plain = await write(server, route, { origin: server.origin, 'content-type': 'text/plain' });
      answers.push(`${route} ${foreign.status} ${await foreign.text()} ${plain.status} ${await plain.text()}`);
    }
    expect(answers).toEqual(writes.map((route) => `${route} 403 {"error":"originRejected"} 400 {"error":"invalidRequest"}`));
  });

  test('a signed-in member gets 403 adminRequired exactly on the routes under /api/admin', async () => {
    const server = shared();
    const member = await server.app.users.create(
      { username: 'bob', displayName: 'bob', passwordHash: null, isAdmin: false },
      apiServerStart,
    );
    if (member === 'usernameTaken') throw new Error('taken');
    const served = await servedRoutes();
    const refused: string[] = [];
    for (const route of served.filter((candidate) => !publicRoutes.includes(candidate))) {
      const response = await call(server, route, await freshSession(server, member.id));
      const text = await response.text();
      if (text === '{"error":"adminRequired"}') refused.push(`${route} ${response.status}`);
    }
    const admin = served.filter((route) => route.split(' ')[1]?.startsWith('/api/admin/'));
    expect(admin.length).toBeGreaterThanOrEqual(8);
    expect(refused).toEqual(admin.map((route) => `${route} 403`));
  });

  test('a signed-in member gets 404 notFound, never 400, for a malformed id on every item read and delete route', async () => {
    const server = shared();
    const member = await server.app.users.create(
      { username: 'carl', displayName: 'carl', passwordHash: null, isAdmin: false },
      apiServerStart,
    );
    if (member === 'usernameTaken') throw new Error('taken');
    const items = (await servedRoutes()).filter(
      (route) => route.includes('/:id') && !route.includes(' /api/admin/') && (route.startsWith('GET ') || route.startsWith('DELETE ')),
    );
    expect(items.length).toBeGreaterThanOrEqual(20);
    const answers: string[] = [];
    for (const route of items) {
      const [method = '', template = ''] = route.split(' ');
      const path = template.replace(':id', 'not-a-uuid').replaceAll(/:[A-Za-z]+/g, sampleId);
      const headers: Record<string, string> = { cookie: await freshSession(server, member.id) };
      if (method !== 'GET') Object.assign(headers, { origin: server.origin, 'content-type': 'application/json' });
      const response = await fetch(`${server.base}${path}`, { method, headers });
      answers.push(`${route} ${response.status} ${await response.text()}`);
    }
    expect(answers).toEqual(items.map((route) => `${route} 404 {"error":"notFound"}`));
  });
});

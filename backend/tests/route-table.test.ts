import { describe, expect, test } from 'bun:test';
import { createAppContext } from '../src/http/app-context';
import { routeSpecs } from '../src/http/route-table';
import { startServer } from '../src/http/server';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { newKey } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const publicRoutes = [
  'GET /api/health',
  'GET /api/setup',
  'POST /api/setup',
  'GET /api/auth/options',
  'POST /api/auth/login',
  'POST /api/auth/register',
  'GET /api/auth/oidc/start',
  'GET /api/auth/oidc/callback',
];

const sampleId = '00000000-0000-4000-8000-000000000001';

test('every public route is in the R19 list', () => {
  const listed = routeSpecs()
    .filter((spec) => spec.access === 'public')
    .map((spec) => `${spec.method} ${spec.path}`);
  expect(listed.length).toBeGreaterThan(0);
  for (const route of listed) expect(publicRoutes).toContain(route);
});

test('every route is unique', () => {
  const keys = routeSpecs().map((spec) => `${spec.method} ${spec.path}`);
  expect(new Set(keys).size).toBe(keys.length);
});

describe.skipIf(!databaseAvailable)('route table', () => {
  test('every non-public route answers 401 signInRequired without a cookie', async () => {
    await withTestDatabase(async (url) => {
      const db = openDatabase(url);
      const settings = { databaseUrl: url, sessionKey: await newKey(), publicUrl: undefined, trustedProxies: [], port: 0 };
      const server = startServer(
        createAppContext(db, settings, () => new Date()),
        { port: 0, hostname: '127.0.0.1' },
      );
      const base = `http://127.0.0.1:${server.port}`;
      try {
        const guarded = routeSpecs().filter((route) => route.access !== 'public');
        expect(guarded.length).toBeGreaterThan(0);
        for (const spec of guarded) {
          const path = spec.path.replaceAll(/:[A-Za-z]+/g, sampleId);
          const init = spec.method === 'GET' ? {} : { body: '{}', headers: { origin: base, 'content-type': 'application/json' } };
          const response = await fetch(`${base}${path}`, { method: spec.method, ...init });
          expect(`${spec.method} ${spec.path} ${response.status}`).toBe(`${spec.method} ${spec.path} 401`);
          expect(await response.json()).toEqual({ error: 'signInRequired' });
        }
      } finally {
        await server.stop(true);
        await closeDatabase(db);
      }
    });
  });

  test('GET /api/health answers ok with no-store', async () => {
    await withTestDatabase(async (url) => {
      const db = openDatabase(url);
      const settings = { databaseUrl: url, sessionKey: await newKey(), publicUrl: undefined, trustedProxies: [], port: 0 };
      const server = startServer(
        createAppContext(db, settings, () => new Date()),
        { port: 0, hostname: '127.0.0.1' },
      );
      const base = `http://127.0.0.1:${server.port}`;
      try {
        const response = await fetch(`${base}/api/health`);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ ok: true });
        const deleted = await fetch(`${base}/api/health`, { method: 'DELETE', headers: { origin: base } });
        expect(deleted.status).toBe(405);
        expect(deleted.headers.get('cache-control')).toBe('no-store');
        expect(await deleted.json()).toEqual({ error: 'methodNotAllowed' });
      } finally {
        await server.stop(true);
        await closeDatabase(db);
      }
    });
  });
});

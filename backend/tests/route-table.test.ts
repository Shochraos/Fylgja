import { describe, expect, test } from 'bun:test';
import { createApi } from '../src/http/api';
import { createAppContext } from '../src/http/app-context';
import { routeSpecs } from '../src/http/route-table';
import { startServer } from '../src/http/server';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { publicRoutes, routeKeys, servedRoutes, withOfflineContext } from './fixtures/api-routes';
import { newKey } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const sampleId = '00000000-0000-4000-8000-000000000001';

test('every R19 public route is served', async () => {
  const served = await servedRoutes();
  expect(publicRoutes.filter((route) => !served.includes(route))).toEqual([]);
});

test('every route is unique', () => {
  const keys = routeSpecs().map((spec) => `${spec.method} ${spec.path}`);
  expect(new Set(keys).size).toBe(keys.length);
});

test('no route is served both natively and through the RouteSpec adapter', async () => {
  const native = await withOfflineContext((context) => routeKeys(createApi(context)));
  expect(native.length).toBeGreaterThan(0);
  const adapted = routeSpecs().map((spec) => `${spec.method} ${spec.path}`);
  expect(adapted.length).toBeGreaterThan(0);
  expect(adapted.filter((route) => native.includes(route))).toEqual([]);
});

describe.skipIf(!databaseAvailable)('route table', () => {
  test('without a cookie, exactly the routes outside the R19 list answer 401 signInRequired', async () => {
    await withTestDatabase(async (url) => {
      const db = openDatabase(url);
      const settings = { databaseUrl: url, sessionKey: await newKey(), publicUrl: undefined, trustedProxies: [], port: 0 };
      const server = startServer(
        createAppContext(db, settings, () => new Date()),
        { port: 0, hostname: '127.0.0.1' },
      );
      const base = `http://127.0.0.1:${server.port}`;
      try {
        const served = await servedRoutes();
        expect(served.length).toBeGreaterThan(publicRoutes.length);
        for (const route of served) {
          const [method = '', template = ''] = route.split(' ');
          const path = template.replaceAll(/:[A-Za-z]+/g, sampleId);
          const init = method === 'GET' ? {} : { body: '{}', headers: { origin: base, 'content-type': 'application/json' } };
          const response = await fetch(`${base}${path}`, { method, redirect: 'manual', ...init });
          const text = await response.text();
          if (publicRoutes.includes(route)) {
            expect(`${route} ${text}`).not.toBe(`${route} {"error":"signInRequired"}`);
          } else {
            expect(`${route} ${response.status}`).toBe(`${route} 401`);
            expect(JSON.parse(text)).toEqual({ error: 'signInRequired' });
          }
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

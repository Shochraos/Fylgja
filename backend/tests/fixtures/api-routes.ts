import type { Hono } from 'hono';
import type { FinTSTransport } from 'lib-fints';
import type { ApiEnv } from '../../src/http/api-env';
import { type AppContext, createAppContext } from '../../src/http/app-context';
import { createServerApp } from '../../src/http/server-app';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { newConfigStore } from './config-store';
import { newKey } from './postgres-store';

export const publicRoutes: readonly string[] = [
  'GET /api/health',
  'GET /api/setup',
  'POST /api/setup',
  'GET /api/auth/options',
  'POST /api/auth/login',
  'POST /api/auth/register',
  'GET /api/auth/oidc/start',
  'GET /api/auth/oidc/callback',
];

export const offlineBankTransport = (): FinTSTransport => () => Promise.reject(new Error('offline test transport'));

export function routeKeys(app: Hono<ApiEnv>): readonly string[] {
  return [...new Set(app.routes.filter((route) => route.method !== 'ALL').map((route) => `${route.method} ${route.path}`))];
}

export async function withOfflineContext<T>(run: (context: AppContext) => T | Promise<T>): Promise<T> {
  const database = { host: '127.0.0.1', port: 1, name: 'offline', user: 'offline', password: 'unused' };
  const config = await newConfigStore();
  const db = openDatabase(database);
  const settings = { database, sessionKey: await newKey(), publicUrl: undefined, trustedProxies: [], configPath: '' };
  try {
    return await run(createAppContext(db, settings, config, () => new Date(), undefined, offlineBankTransport));
  } finally {
    await closeDatabase(db);
  }
}

export function servedRoutes(): Promise<readonly string[]> {
  return withOfflineContext((context) => routeKeys(createServerApp(context, { accessLog: () => undefined })));
}

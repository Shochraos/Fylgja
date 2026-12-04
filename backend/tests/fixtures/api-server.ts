import type { SQL } from 'bun';
import type { OidcClient } from '../../src/auth/oidc-client';
import { type AppContext, createAppContext } from '../../src/http/app-context';
import type { RouteSpec } from '../../src/http/route-spec';
import { startServer } from '../../src/http/server';
import type { ServerSettings } from '../../src/http/server-settings';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { newKey, withClient } from './postgres-store';
import { withTestDatabase } from './test-database';

export const apiServerStart = new Date('2026-12-04T10:00:00.000Z');

export type WriteMethod = 'POST' | 'PUT' | 'DELETE';

export interface ApiServerOptions {
  readonly routes?: readonly RouteSpec[];
  readonly clock?: () => Date;
  readonly settings?: Partial<Pick<ServerSettings, 'publicUrl' | 'trustedProxies'>>;
  readonly oidcClient?: OidcClient;
}

export interface ApiServer {
  readonly app: AppContext;
  readonly sql: SQL;
  readonly base: string;
  readonly origin: string;
  readonly texts: readonly string[];
  readonly get: (path: string, cookie?: string) => Promise<Response>;
  readonly post: (path: string, body: unknown, cookie?: string) => Promise<Response>;
  readonly send: (method: WriteMethod, path: string, body: unknown, cookie?: string) => Promise<Response>;
}

export function sessionCookieOf(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

function clients(base: string, origin: string, texts: string[]): Pick<ApiServer, 'get' | 'post' | 'send'> {
  const recorded = async (response: Response): Promise<Response> => {
    texts.push(await response.clone().text());
    return response;
  };
  const send = async (method: WriteMethod, path: string, body: unknown, cookie?: string): Promise<Response> => {
    const headers: Record<string, string> = { origin, 'content-type': 'application/json' };
    if (cookie !== undefined) headers.cookie = cookie;
    return recorded(await fetch(`${base}${path}`, { method, body: JSON.stringify(body), headers }));
  };
  const get = async (path: string, cookie?: string): Promise<Response> =>
    recorded(await fetch(`${base}${path}`, cookie === undefined ? {} : { headers: { cookie } }));
  const post = (path: string, body: unknown, cookie?: string): Promise<Response> => send('POST', path, body, cookie);
  return { get, post, send };
}

export async function withServer(run: (server: ApiServer) => Promise<void>, options: ApiServerOptions = {}): Promise<void> {
  await withTestDatabase(async (url) => {
    const db = openDatabase(url);
    const settings: ServerSettings = {
      databaseUrl: url,
      sessionKey: await newKey(),
      publicUrl: undefined,
      trustedProxies: [],
      port: 0,
      ...options.settings,
    };
    const app = createAppContext(db, settings, options.clock ?? (() => apiServerStart), options.oidcClient);
    const server = startServer(app, {
      port: 0,
      hostname: '127.0.0.1',
      ...(options.routes === undefined ? {} : { routes: options.routes }),
    });
    const base = `http://127.0.0.1:${server.port}`;
    const origin = settings.publicUrl?.origin ?? base;
    const texts: string[] = [];
    try {
      await withClient(url, (sql) => run({ app, sql, base, origin, texts, ...clients(base, origin, texts) }));
    } finally {
      await server.stop(true);
      await closeDatabase(db);
    }
  });
}

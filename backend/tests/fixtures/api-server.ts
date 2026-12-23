import type { SQL } from 'bun';
import type { Hono } from 'hono';
import type { FinTSTransport } from 'lib-fints';
import type { OidcClient } from '../../src/auth/oidc-client';
import type { AppConfig } from '../../src/config/app-config';
import type { ConfigWriter } from '../../src/config/config-store';
import type { LogWriter } from '../../src/http/access-log';
import type { ApiEnv } from '../../src/http/api-env';
import { type AppContext, createAppContext } from '../../src/http/app-context';
import { startServer } from '../../src/http/server';
import type { ServerSettings } from '../../src/http/server-settings';
import type { BalanceModel } from '../../src/ml/balance-model';
import type { CategoryModel } from '../../src/ml/category-model';
import type { GoalModel } from '../../src/ml/goal-model';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { offlineBankTransport } from './api-routes';
import { newConfigFile } from './config-store';
import { newKey, withClient } from './postgres-store';
import { withTestDatabase } from './test-database';

export const apiServerStart = new Date('2026-12-04T10:00:00.000Z');

export type WriteMethod = 'POST' | 'PUT' | 'DELETE';

export interface ApiServerOptions {
  readonly testRoutes?: (app: AppContext) => Hono<ApiEnv>;
  readonly accessLog?: LogWriter;
  readonly clock?: () => Date;
  readonly settings?: Partial<Pick<ServerSettings, 'publicUrl' | 'trustedProxies'>>;
  readonly config?: Partial<AppConfig>;
  readonly configWrite?: ConfigWriter;
  readonly oidcClient?: OidcClient;
  readonly bankTransport?: () => FinTSTransport;
  readonly categoryModel?: CategoryModel;
  readonly goalModel?: GoalModel;
  readonly balanceModel?: BalanceModel;
  readonly modelWaitMs?: number;
  readonly log?: (line: string) => void;
}

const modelSettleMs = 5_000;
const runSettleMs = 30_000;

export interface ApiServer {
  readonly app: AppContext;
  readonly sql: SQL;
  readonly configPath: string;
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

type ModelOptions = Pick<ApiServerOptions, 'categoryModel' | 'goalModel' | 'balanceModel' | 'modelWaitMs' | 'log'>;

type AppContextOptions = ModelOptions &
  Pick<ApiServerOptions, 'clock' | 'settings' | 'config' | 'configWrite' | 'oidcClient' | 'bankTransport'>;

function modelOptions({ categoryModel, goalModel, balanceModel, modelWaitMs, log }: ModelOptions): ModelOptions {
  return {
    ...(categoryModel === undefined ? {} : { categoryModel }),
    ...(goalModel === undefined ? {} : { goalModel }),
    ...(balanceModel === undefined ? {} : { balanceModel }),
    ...(modelWaitMs === undefined ? {} : { modelWaitMs }),
    ...(log === undefined ? {} : { log }),
  };
}

async function withContext(
  options: AppContextOptions,
  run: (app: AppContext, database: DatabaseSettings, configPath: string) => Promise<void>,
): Promise<void> {
  await withTestDatabase(async (database) => {
    const { path: configPath, store: config } = await newConfigFile(options.config, options.configWrite);
    const db = openDatabase(database);
    const settings: ServerSettings = {
      database,
      sessionKey: await newKey(),
      publicUrl: undefined,
      trustedProxies: [],
      configPath: '',
      ...(process.env.ML_PYTHON ? { mlPython: process.env.ML_PYTHON } : {}),
      ...options.settings,
    };
    const app = createAppContext(
      db,
      settings,
      config,
      options.clock ?? (() => apiServerStart),
      options.oidcClient,
      options.bankTransport ?? offlineBankTransport,
      modelOptions(options),
    );
    try {
      await run(app, database, configPath);
    } finally {
      await app.modelRuns.stop(modelSettleMs);
      await app.runner.stop(runSettleMs);
      await closeDatabase(db);
    }
  });
}

export function withServer(run: (server: ApiServer) => Promise<void>, options: ApiServerOptions = {}): Promise<void> {
  return withContext(options, async (app, database, configPath) => {
    const server = startServer(app, {
      port: 0,
      hostname: '127.0.0.1',
      accessLog: options.accessLog ?? (() => undefined),
      ...(options.testRoutes === undefined ? {} : { testRoutes: options.testRoutes(app) }),
    });
    const base = `http://127.0.0.1:${server.port}`;
    const origin = app.settings.publicUrl?.origin ?? base;
    const texts: string[] = [];
    try {
      await withClient(database, (sql) => run({ app, sql, configPath, base, origin, texts, ...clients(base, origin, texts) }));
    } finally {
      await server.stop(true);
    }
  });
}

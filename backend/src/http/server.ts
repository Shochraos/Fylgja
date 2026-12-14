import type { Server } from 'bun';
import type { Hono } from 'hono';
import type { LogWriter } from './access-log';
import type { ApiEnv } from './api-env';
import type { AppContext } from './app-context';
import type { FrontendHandler } from './frontend-pages';
import { failure } from './json-response';
import { createServerApp } from './server-app';

export interface ServerOptions {
  readonly port: number;
  readonly hostname?: string;
  readonly testRoutes?: Hono<ApiEnv>;
  readonly accessLog?: LogWriter;
  readonly frontend?: FrontendHandler;
}

export function startServer(context: AppContext, options: ServerOptions): Server<undefined> {
  const app = createServerApp(context, {
    ...(options.testRoutes === undefined ? {} : { testRoutes: options.testRoutes }),
    ...(options.accessLog === undefined ? {} : { accessLog: options.accessLog }),
    ...(options.frontend === undefined ? {} : { frontend: options.frontend }),
  });
  return Bun.serve({
    port: options.port,
    ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
    fetch: (request, server) => app.fetch(request, { server }),
    error: () => failure('internalError'),
  });
}

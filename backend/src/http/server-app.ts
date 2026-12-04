import { Hono } from 'hono';
import { requestId } from 'hono/request-id';
import { routePath } from 'hono/route';
import { secureHeaders } from 'hono/secure-headers';
import { accessLog, type LogWriter, loggedMethod } from './access-log';
import { createApi } from './api';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { clientAddress } from './client-address';
import { notFoundOrMethodNotAllowed } from './method-not-allowed';
import { responseHeaders } from './response-headers';
import { createRouteSpecRoutes } from './route-spec-adapter';

export interface ServerAppOptions {
  readonly testRoutes?: Hono<ApiEnv>;
  readonly accessLog?: LogWriter;
}

const standardOutput: LogWriter = (line) => {
  process.stdout.write(line);
};

export function createServerApp(context: AppContext, options: ServerAppOptions = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>()
    .use(requestId({ headerName: '' }))
    .use(responseHeaders)
    .use(secureHeaders({ contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] }, xFrameOptions: 'DENY' }))
    .use(accessLog(options.accessLog ?? standardOutput))
    .use(clientAddress(context.settings.trustedProxies));
  if (options.testRoutes !== undefined) app.route('/api/test', options.testRoutes);
  app.route('/', createApi(context));
  app.route('/', createRouteSpecRoutes(context));
  app.notFound(notFoundOrMethodNotAllowed(app));
  app.onError((_error, c) => {
    process.stderr.write(`Request failed: ${loggedMethod(c)} ${routePath(c)} ${c.var.requestId}\n`);
    return fail(c, 'internalError');
  });
  return app;
}

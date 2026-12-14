import { Hono } from 'hono';
import { requestId } from 'hono/request-id';
import { routePath } from 'hono/route';
import { accessLog, type LogWriter, loggedMethod } from './access-log';
import { createApi } from './api';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { clientAddress } from './client-address';
import { exceptFrontendPages, type FrontendHandler, frontendPages } from './frontend-pages';
import { notFoundOrMethodNotAllowed } from './method-not-allowed';
import { responseHeaders } from './response-headers';
import { securityHeaders } from './security-headers';

export interface ServerAppOptions {
  readonly testRoutes?: Hono<ApiEnv>;
  readonly accessLog?: LogWriter;
  readonly frontend?: FrontendHandler;
}

const standardOutput: LogWriter = (line) => {
  process.stdout.write(line);
};

export function createServerApp(context: AppContext, options: ServerAppOptions = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>()
    .use(requestId({ headerName: '' }))
    .use(exceptFrontendPages(responseHeaders))
    .use(exceptFrontendPages(securityHeaders))
    .use(accessLog(options.accessLog ?? standardOutput))
    .use(clientAddress(context.settings.trustedProxies));
  if (options.testRoutes !== undefined) app.route('/api/test', options.testRoutes);
  app.route('/', createApi(context));
  if (options.frontend !== undefined) app.use(frontendPages(options.frontend));
  app.notFound(notFoundOrMethodNotAllowed(app));
  app.onError((_error, c) => {
    process.stderr.write(`Request failed: ${loggedMethod(c)} ${routePath(c)} ${c.var.requestId}\n`);
    return fail(c, 'internalError');
  });
  return app;
}

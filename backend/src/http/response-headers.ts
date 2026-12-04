import { createMiddleware } from 'hono/factory';
import type { ApiEnv } from './api-env';

export const cacheControl = 'no-store';

export const responseHeaders = createMiddleware<ApiEnv>(async (c, next) => {
  await next();
  c.header('X-Request-Id', c.var.requestId);
  c.header('Cache-Control', cacheControl);
});

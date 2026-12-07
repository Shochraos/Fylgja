import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import { isAllowedOrigin } from './origin-check';
import { isJsonContentType, maxBodyBytes } from './request-body';

export const writeFailures = ['invalidRequest', 'originRejected'] as const;

const safeMethods: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

export function writeGuards(publicUrl: URL | undefined, maxSize = maxBodyBytes) {
  const limit = bodyLimit({ maxSize, onError: (c) => fail(c, 'invalidRequest') });
  return createMiddleware<ApiEnv>(async (c, next) => {
    if (safeMethods.has(c.req.method)) return next();
    const origin = { origin: c.req.header('origin') ?? null, host: c.req.header('host') ?? null };
    if (!isAllowedOrigin(origin, publicUrl)) return fail(c, 'originRejected');
    if (!isJsonContentType(c.req.header('content-type') ?? null)) return fail(c, 'invalidRequest');
    return limit(c, next);
  });
}

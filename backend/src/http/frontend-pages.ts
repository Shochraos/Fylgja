import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { ApiEnv } from './api-env';

// The built frontend's page handler (`dist/server/server.js`): static files and server-rendered pages.
export interface FrontendHandler {
  fetch(request: Request): Response | Promise<Response>;
}

function isFrontendHandler(value: unknown): value is FrontendHandler {
  return typeof value === 'object' && value !== null && typeof (value as { fetch?: unknown }).fetch === 'function';
}

export async function loadFrontend(dir: string): Promise<FrontendHandler | 'frontendUnavailable'> {
  try {
    const module: { default?: unknown } = await import(pathToFileURL(join(dir, 'server', 'server.js')).href);
    return isFrontendHandler(module.default) ? module.default : 'frontendUnavailable';
  } catch {
    return 'frontendUnavailable';
  }
}

export function isFrontendRequest(method: string, path: string): boolean {
  return (method === 'GET' || method === 'HEAD') && path !== '/api' && !path.startsWith('/api/');
}

// Registered after the API routes: answers non-API GET and HEAD from the frontend and lets every
// other request fall through to the JSON 404/405. A handler error reaches the app's onError.
export function frontendPages(frontend: FrontendHandler) {
  return createMiddleware<ApiEnv>(async (c, next) => {
    if (!isFrontendRequest(c.req.method, c.req.path)) return next();
    const page = await frontend.fetch(c.req.raw);
    c.set('frontendPage', true);
    return page;
  });
}

// Runs an API header middleware on every response except a page the frontend answered, which
// carries its own headers. The wrapped middleware must do all its work after `next()`.
export function exceptFrontendPages(middleware: MiddlewareHandler<ApiEnv>): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    await next();
    if (c.var.frontendPage === true) return;
    await middleware(c, async () => undefined);
  };
}

import type { Context, Hono } from 'hono';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';

function routeMethods(app: Hono<ApiEnv>): readonly string[] {
  return [...new Set(app.routes.map((route) => route.method).filter((method) => method !== 'ALL'))];
}

function pathHasRoute(app: Hono<ApiEnv>, method: string, path: string): boolean {
  return app.router.match(method, path)[0].some(([[, route]]) => route.method !== 'ALL');
}

export function notFoundOrMethodNotAllowed(app: Hono<ApiEnv>) {
  return (c: Context<ApiEnv>) => {
    const known = routeMethods(app).some((method) => pathHasRoute(app, method, c.req.path));
    return known ? fail(c, 'methodNotAllowed') : fail(c, 'notFound');
  };
}

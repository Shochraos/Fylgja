import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { matchedRoutes } from 'hono/route';
import type { ApiEnv } from './api-env';

export type LogWriter = (line: string) => void;

const loggedMethods: ReadonlySet<string> = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

export function loggedMethod(c: Context): string {
  return loggedMethods.has(c.req.method) ? c.req.method : 'OTHER';
}

function matchedPattern(c: Context): string {
  const routes = matchedRoutes(c).filter((route) => route.method !== 'ALL');
  return routes[routes.length - 1]?.path ?? '-';
}

export function accessLog(write: LogWriter) {
  return createMiddleware<ApiEnv>(async (c, next) => {
    const started = performance.now();
    await next();
    const duration = Math.round(performance.now() - started);
    const line = `${loggedMethod(c)} ${matchedPattern(c)} ${c.res.status} ${duration}ms ${c.var.requestId}\n`;
    try {
      write(line);
    } catch {
      process.stderr.write(`Access log write failed: ${c.var.requestId}\n`);
    }
  });
}

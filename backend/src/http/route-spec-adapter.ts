import { type Context, Hono } from 'hono';
import type { SessionRecord, UserRecord } from '../auth/auth-store';
import { adminGuard } from './admin-guard';
import type { ApiEnv } from './api-env';
import type { AppContext } from './app-context';
import type { RouteContext, RouteSpec } from './route-spec';
import { routeSpecs } from './route-table';
import { sessionGuard } from './session-guard';
import { writeGuards } from './write-guards';

interface SignedIn {
  readonly user: UserRecord;
  readonly session: SessionRecord;
}

function routeContext<E extends ApiEnv>(c: Context<E>, app: AppContext, signedIn: SignedIn | undefined): RouteContext {
  return { request: c.req.raw, params: c.req.param(), app, clientIp: c.var.clientIp, user: signedIn?.user, session: signedIn?.session };
}

function mount(routes: Hono<ApiEnv>, app: AppContext, spec: RouteSpec): void {
  const writes = writeGuards(app.settings.publicUrl);
  if (spec.access === 'public') {
    routes.on(spec.method, spec.path, writes, (c) => spec.handler(routeContext(c, app, undefined)));
    return;
  }
  const session = sessionGuard(app, {
    duringPasswordChange: spec.duringPasswordChange === true,
    clearsCookieWhenSignedOut: spec.clearsCookieWhenSignedOut === true,
  });
  if (spec.access === 'admin')
    routes.on(spec.method, spec.path, writes, session, adminGuard, (c) => spec.handler(routeContext(c, app, c.var)));
  else routes.on(spec.method, spec.path, writes, session, (c) => spec.handler(routeContext(c, app, c.var)));
}

export function createRouteSpecRoutes(app: AppContext, specs: readonly RouteSpec[] = routeSpecs()): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  for (const spec of specs) mount(routes, app, spec);
  return routes;
}

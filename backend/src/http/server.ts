import type { BunRequest, Server } from 'bun';
import type { AppContext } from './app-context';
import { clearedSessionCookie } from './cookies';
import { failure } from './json-response';
import { isAllowedOrigin } from './origin-check';
import { resolveSession } from './request-auth';
import { isJsonContentType } from './request-body';
import type { RouteSpec } from './route-spec';
import { routeSpecs } from './route-table';
import { clientAddress } from './trusted-proxy';

export interface ServerOptions {
  readonly port: number;
  readonly hostname?: string;
  readonly routes?: readonly RouteSpec[];
}

type PathHandler = (request: BunRequest, server: Server<undefined>) => Promise<Response>;

const unknownPeer = 'unknown';

function originAllowed(app: AppContext, request: Request): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  return isAllowedOrigin({ origin, host }, app.settings.publicUrl);
}

function noStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('cache-control', 'no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function signedOutHeaders(spec: RouteSpec): HeadersInit | undefined {
  return spec.clearsCookieWhenSignedOut === true ? { 'set-cookie': clearedSessionCookie() } : undefined;
}

async function guarded(app: AppContext, spec: RouteSpec, request: BunRequest, clientIp: string): Promise<Response> {
  if (spec.method !== 'GET' && !originAllowed(app, request)) return failure('originRejected');
  if (spec.method !== 'GET' && !isJsonContentType(request.headers.get('content-type'))) return failure('invalidRequest');
  const params: Readonly<Record<string, string>> = request.params;
  if (spec.access === 'public') return spec.handler({ request, params, app, clientIp, user: undefined, session: undefined });
  const resolved = await resolveSession(app, request);
  if (resolved === undefined) return failure('signInRequired', signedOutHeaders(spec));
  const { user, session } = resolved;
  if (user.mustChangePassword && spec.duringPasswordChange !== true) return failure('passwordChangeRequired');
  if (spec.access === 'admin' && !user.isAdmin) return failure('adminRequired');
  return spec.handler({ request, params, app, clientIp, user, session });
}

async function runRoute(app: AppContext, spec: RouteSpec, request: BunRequest, server: Server<undefined>): Promise<Response> {
  try {
    const peer = server.requestIP(request)?.address ?? unknownPeer;
    const clientIp = clientAddress(peer, request.headers.get('x-forwarded-for'), app.settings.trustedProxies);
    return noStore(await guarded(app, spec, request, clientIp));
  } catch {
    process.stderr.write(`Request failed: ${spec.method} ${spec.path}\n`);
    return failure('internalError');
  }
}

function pathHandler(app: AppContext, specs: readonly RouteSpec[]): PathHandler {
  return async (request, server) => {
    const spec = specs.find((candidate) => candidate.method === request.method);
    return spec === undefined ? failure('methodNotAllowed') : runRoute(app, spec, request, server);
  };
}

function groupByPath(specs: readonly RouteSpec[]): Map<string, RouteSpec[]> {
  const groups = new Map<string, RouteSpec[]>();
  for (const spec of specs) groups.set(spec.path, [...(groups.get(spec.path) ?? []), spec]);
  return groups;
}

export function startServer(app: AppContext, options: ServerOptions): Server<undefined> {
  const routes: Record<string, PathHandler> = {};
  for (const [path, specs] of groupByPath(options.routes ?? routeSpecs())) routes[path] = pathHandler(app, specs);
  return Bun.serve({
    port: options.port,
    ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
    routes,
    fetch: () => failure('notFound'),
    error: () => failure('internalError'),
  });
}

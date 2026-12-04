import type { AppSettings, SessionRecord, UserRecord } from '../auth/auth-store';
import { signInLocally } from '../auth/local-sign-in';
import { changePassword } from '../auth/password-change';
import { registerLocalUser } from '../auth/registration';
import { clearedSessionCookie } from './cookies';
import { failure, jsonResponse, noContent } from './json-response';
import { readJsonBody } from './request-body';
import type { RouteContext, RouteSpec } from './route-spec';
import { startSession } from './session-start';
import { userJson } from './user-json';

interface OidcOption {
  readonly label: string;
}

interface SignedIn {
  readonly user: UserRecord;
  readonly session: SessionRecord;
}

function signedIn({ user, session }: RouteContext): SignedIn | undefined {
  return user === undefined || session === undefined ? undefined : { user, session };
}

function oidcOption(settings: AppSettings, publicUrl: URL | undefined): OidcOption | null {
  return settings.oidc === null || publicUrl === undefined ? null : { label: settings.oidc.label };
}

async function options({ app }: RouteContext): Promise<Response> {
  const settings = await app.appSettings.read();
  return jsonResponse({ registration: settings.registrationOpen, oidc: oidcOption(settings, app.settings.publicUrl) });
}

async function login({ app, request, clientIp }: RouteContext): Promise<Response> {
  const body = await readJsonBody(request);
  if (typeof body === 'string') return failure(body);
  const input = { username: body.username, password: body.password };
  const result = await signInLocally({ users: app.users, throttle: app.throttle }, input, clientIp);
  return typeof result === 'string' ? failure(result) : startSession(app, result, 200);
}

async function register({ app, request }: RouteContext): Promise<Response> {
  const body = await readJsonBody(request);
  if (typeof body === 'string') return failure(body);
  const input = { username: body.username, password: body.password, displayName: body.displayName };
  const result = await registerLocalUser({ users: app.users, settings: app.appSettings, now: app.clock() }, input);
  return typeof result === 'string' ? failure(result) : startSession(app, result, 201);
}

async function logout(ctx: RouteContext): Promise<Response> {
  const current = signedIn(ctx);
  if (current === undefined) return failure('signInRequired');
  await ctx.app.sessions.remove(current.session.id);
  return noContent({ 'set-cookie': clearedSessionCookie() });
}

async function me(ctx: RouteContext): Promise<Response> {
  const current = signedIn(ctx);
  return current === undefined ? failure('signInRequired') : jsonResponse({ user: userJson(current.user) });
}

async function password(ctx: RouteContext): Promise<Response> {
  const current = signedIn(ctx);
  if (current === undefined) return failure('signInRequired');
  const body = await readJsonBody(ctx.request);
  if (typeof body === 'string') return failure(body);
  const { app } = ctx;
  const deps = { users: app.users, sessions: app.sessions, throttle: app.throttle, now: app.clock() };
  const caller = { user: current.user, sessionId: current.session.id, ip: ctx.clientIp };
  const result = await changePassword(deps, caller, { current: body.current, next: body.next });
  return result === 'changed' ? noContent() : failure(result);
}

export const authRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/auth/options', access: 'public', handler: options },
  { method: 'POST', path: '/api/auth/login', access: 'public', handler: login },
  { method: 'POST', path: '/api/auth/register', access: 'public', handler: register },
  {
    method: 'POST',
    path: '/api/auth/logout',
    access: 'session',
    duringPasswordChange: true,
    clearsCookieWhenSignedOut: true,
    handler: logout,
  },
  { method: 'GET', path: '/api/auth/me', access: 'session', duringPasswordChange: true, handler: me },
  { method: 'POST', path: '/api/auth/password', access: 'session', duringPasswordChange: true, handler: password },
];

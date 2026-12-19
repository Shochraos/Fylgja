import { expect } from 'bun:test';
import type { OidcSettings } from '../../src/auth/auth-store';
import { applyOidcPlan, type OidcUpdate, prepareOidc } from '../../src/auth/oidc-settings';
import type { ApiServer } from './api-server';
import type { FakeOidcProvider } from './fake-oidc-provider';

export const publicUrl = new URL('https://finance.example.test');
export const oidcCookieAttributes = ['HttpOnly', 'Max-Age=600', 'Path=/api/auth/oidc', 'SameSite=Lax', 'Secure'];
export const clearedOidcCookie = ['fylgja_oidc=', 'HttpOnly', 'Max-Age=0', 'Path=/api/auth/oidc', 'SameSite=Lax', 'Secure'];

export async function saveOidc(server: ApiServer, provider: FakeOidcProvider, update: Partial<OidcUpdate> = {}): Promise<void> {
  const { sessionKey } = server.app;
  const full = { issuer: provider.issuer, clientId: provider.clientId, clientSecret: provider.clientSecret, label: 'Company', ...update };
  const plan = await prepareOidc({ sessionKey, publicUrl, discover: (issuer) => server.app.oidc.discover(issuer) }, full);
  if (typeof plan === 'string') throw new Error(plan);
  const saved = await server.app.config.update(async (current) => {
    const oidc = await applyOidcPlan(sessionKey, current.oidc, plan);
    return oidc === 'invalidRequest' ? oidc : { ...current, oidc };
  });
  expect(saved).toBe('saved');
}

export async function storeOidc(server: ApiServer, change: Partial<OidcSettings>): Promise<void> {
  const saved = await server.app.config.update((current) => {
    if (current.oidc === null) return 'oidcMissing';
    return { ...current, oidc: { ...current.oidc, ...change } };
  });
  expect(saved).toBe('saved');
}

export function navigate(server: ApiServer, path: string, cookie?: string): Promise<Response> {
  return fetch(`${server.base}${path}`, { redirect: 'manual', headers: cookie === undefined ? {} : { cookie } });
}

export function cookieNamed(response: Response, name: string): string | undefined {
  return response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`));
}

export function pair(cookie: string | undefined): string {
  return (cookie ?? '').split(';')[0] ?? '';
}

export interface StartedSignIn {
  readonly response: Response;
  readonly authorizationUrl: URL;
  readonly oidcCookie: string;
}

export async function startSignIn(server: ApiServer): Promise<StartedSignIn> {
  const response = await navigate(server, '/api/auth/oidc/start');
  expect(response.status).toBe(302);
  return {
    response,
    authorizationUrl: new URL(response.headers.get('location') ?? ''),
    oidcCookie: pair(cookieNamed(response, 'fylgja_oidc')),
  };
}

export function callbackPath(url: URL): string {
  return `${url.pathname}${url.search}`;
}

export async function signInAs(
  server: ApiServer,
  provider: FakeOidcProvider,
  subject: string,
  claims: Record<string, unknown> = {},
): Promise<Response> {
  const started = await startSignIn(server);
  const callback = await provider.approve(started.authorizationUrl, subject, claims);
  return navigate(server, callbackPath(callback), started.oidcCookie);
}

export async function startLink(
  server: ApiServer,
  cookie: string,
  current?: string,
): Promise<{ readonly url: URL; readonly oidcCookie: string; readonly response: Response }> {
  const response = await server.post('/api/auth/oidc/link', current === undefined ? {} : { current }, cookie);
  expect(response.status).toBe(200);
  const { url } = (await response.clone().json()) as { url: string };
  return { url: new URL(url), oidcCookie: pair(cookieNamed(response, 'fylgja_oidc')), response };
}

export async function oidcRowCounts(server: ApiServer): Promise<{ users: number; sessions: number; identities: number }> {
  const [row]: { users: number; sessions: number; identities: number }[] = await server.sql`
    select (select count(*)::int from users) as users,
      (select count(*)::int from sessions) as sessions,
      (select count(*)::int from user_identities) as identities`;
  if (row === undefined) throw new Error('no counts');
  return row;
}

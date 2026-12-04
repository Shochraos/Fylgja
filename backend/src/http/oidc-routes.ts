import type { OidcFlowPurpose, OidcFlowRecord, UserRecord } from '../auth/auth-store';
import type { OidcClaims, OidcClientConfig, OidcProvider } from '../auth/oidc-client';
import { oidcRedirectUri, openClientSecret } from '../auth/oidc-settings';
import { beginOidcFlow, linkMayProceed, signInWithOidc } from '../auth/oidc-sign-in';
import { hashSessionToken, newSessionToken } from '../auth/session-token';
import type { ApiReason } from './api-reasons';
import type { AppContext } from './app-context';
import { readCookie, sessionCookie } from './cookies';
import { failure, jsonResponse, noContent } from './json-response';
import { resolveSession } from './request-auth';
import { readJsonBody } from './request-body';
import type { RouteContext, RouteSpec } from './route-spec';

export const oidcCookieName = 'ft_oidc';
const oidcCookieAttributes = 'Path=/api/auth/oidc; HttpOnly; Secure; SameSite=Lax';
const oidcCookieMaxAgeSeconds = 600;

interface LoadedProvider {
  readonly provider: OidcProvider;
  readonly client: OidcClientConfig;
  readonly redirectUri: string;
}

interface StartedRedirect {
  readonly url: URL;
  readonly cookie: string;
}

function oidcCookie(binding: string): string {
  return `${oidcCookieName}=${binding}; ${oidcCookieAttributes}; Max-Age=${oidcCookieMaxAgeSeconds}`;
}

function clearedOidcCookie(): string {
  return `${oidcCookieName}=; ${oidcCookieAttributes}; Max-Age=0`;
}

function redirect(location: string, cookies: readonly string[]): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

function failedNavigation(reason: ApiReason): Response {
  return redirect(`/?error=${reason}`, [clearedOidcCookie()]);
}

async function loadProvider(app: AppContext): Promise<LoadedProvider | 'oidcNotConfigured' | 'oidcDiscoveryFailed'> {
  const { oidc } = await app.appSettings.read();
  const { publicUrl } = app.settings;
  if (oidc === null || publicUrl === undefined) return 'oidcNotConfigured';
  const clientSecret = await openClientSecret(app.sessionKey, oidc);
  if (clientSecret === undefined) return 'oidcNotConfigured';
  const provider = await app.oidc.discover(new URL(oidc.issuer));
  if (provider === 'oidcDiscoveryFailed') return provider;
  return { provider, client: { clientId: oidc.clientId, clientSecret }, redirectUri: oidcRedirectUri(publicUrl) };
}

async function startFlow(
  app: AppContext,
  loaded: LoadedProvider,
  purpose: OidcFlowPurpose,
  userId: string | null,
): Promise<StartedRedirect> {
  const flow = await beginOidcFlow(app.flows, purpose, userId, app.clock());
  const params = { redirectUri: loaded.redirectUri, state: flow.state, nonce: flow.nonce, codeVerifier: flow.codeVerifier };
  const url = await app.oidc.authorizationUrl(loaded.provider, loaded.client, params);
  return { url, cookie: oidcCookie(flow.binding) };
}

async function start({ app }: RouteContext): Promise<Response> {
  const loaded = await loadProvider(app);
  if (typeof loaded === 'string') return failedNavigation(loaded);
  const { url, cookie } = await startFlow(app, loaded, 'signIn', null);
  return redirect(url.href, [cookie]);
}

async function consumeFlow(app: AppContext, request: Request, state: string | null): Promise<OidcFlowRecord | undefined> {
  const stateHash = state === null ? undefined : hashSessionToken(state);
  const binding = readCookie(request, oidcCookieName);
  const bindingHash = binding === undefined ? undefined : hashSessionToken(binding);
  if (stateHash === undefined || bindingHash === undefined) return undefined;
  return app.flows.consume(stateHash, bindingHash, app.clock());
}

async function signedInRedirect(app: AppContext, user: UserRecord): Promise<Response> {
  const { token, hash } = newSessionToken();
  await app.sessions.create(user.id, hash, app.clock());
  return redirect('/', [sessionCookie(token), clearedOidcCookie()]);
}

async function finishFlow(app: AppContext, flow: OidcFlowRecord, claims: OidcClaims): Promise<Response> {
  const now = app.clock();
  if (flow.purpose === 'link' && flow.userId !== null) {
    const linked = await app.identities.link(flow.userId, claims.issuer, claims.subject, now);
    return linked === 'linked' ? redirect('/', [clearedOidcCookie()]) : failedNavigation(linked);
  }
  const user = await signInWithOidc({ identities: app.identities, settings: app.appSettings, now }, claims);
  return typeof user === 'string' ? failedNavigation(user) : signedInRedirect(app, user);
}

async function callback({ app, request }: RouteContext): Promise<Response> {
  const callbackUrl = new URL(request.url);
  const state = callbackUrl.searchParams.get('state');
  const flow = await consumeFlow(app, request, state);
  if (flow === undefined || state === null) return failedNavigation('oidcFlowInvalid');
  if (flow.purpose === 'link' && !linkMayProceed(flow.userId, (await resolveSession(app, request))?.user.id)) {
    return failedNavigation('oidcFlowInvalid');
  }
  const loaded = await loadProvider(app);
  if (typeof loaded === 'string') return failedNavigation(loaded);
  const claims = await app.oidc.completeCallback(loaded.provider, loaded.client, {
    callbackUrl,
    redirectUri: loaded.redirectUri,
    expectedState: state,
    expectedNonce: flow.nonce,
    codeVerifier: flow.codeVerifier,
  });
  return claims === 'oidcRejected' ? failedNavigation(claims) : finishFlow(app, flow, claims);
}

async function startLink({ app, request, user }: RouteContext): Promise<Response> {
  if (user === undefined) return failure('signInRequired');
  const body = await readJsonBody(request);
  if (typeof body === 'string') return failure(body);
  const loaded = await loadProvider(app);
  if (typeof loaded === 'string') return failure(loaded);
  const { url, cookie } = await startFlow(app, loaded, 'link', user.id);
  return jsonResponse({ url: url.href }, 200, { 'set-cookie': cookie });
}

async function unlink({ app, request, user }: RouteContext): Promise<Response> {
  if (user === undefined) return failure('signInRequired');
  const body = await readJsonBody(request);
  if (typeof body === 'string') return failure(body);
  const result = await app.identities.unlink(user.id);
  return result === 'unlinked' ? noContent() : failure(result);
}

export const oidcRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/auth/oidc/start', access: 'public', handler: start },
  { method: 'GET', path: '/api/auth/oidc/callback', access: 'public', handler: callback },
  { method: 'POST', path: '/api/auth/oidc/link', access: 'session', handler: startLink },
  { method: 'DELETE', path: '/api/auth/oidc/link', access: 'session', handler: unlink },
];

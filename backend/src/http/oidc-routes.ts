import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { OidcFlowPurpose, OidcFlowRecord, UserRecord } from '../auth/auth-store';
import { confirmCurrentPassword } from '../auth/current-password';
import type { OidcClientConfig, OidcProvider } from '../auth/oidc-client';
import { oidcRedirectUri, openClientSecret } from '../auth/oidc-settings';
import { beginOidcFlow, linkMayProceed, signInWithOidc } from '../auth/oidc-sign-in';
import { hashSessionToken } from '../auth/session-token';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { ApiReason } from './api-reasons';
import type { AppContext } from './app-context';
import { clearOidcCookie, readOidcCookie, setOidcCookie } from './cookies';
import { jsonBody, jsonObject } from './json-body';
import { callbackParameters, linkBody, linkStartResponse } from './oidc-schemas';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses, redirectResponses } from './openapi-responses';
import { rateLimitAddress } from './rate-limit-address';
import { resolveSession } from './request-auth';
import { sessionGuard, signedInFailures } from './session-guard';
import { startSession } from './session-start';
import { writeFailures, writeGuards } from './write-guards';

interface LoadedProvider {
  readonly provider: OidcProvider;
  readonly client: OidcClientConfig;
  readonly redirectUri: string;
}

interface StartedFlow {
  readonly url: URL;
  readonly binding: string;
}

interface CallbackInput {
  readonly request: Request;
  readonly binding: string | undefined;
}

interface ProviderCallback {
  readonly url: URL;
  readonly state: string;
}

type CallbackOutcome = ApiReason | UserRecord | 'linked';

const sessionFailures = [...signedInFailures, ...writeFailures] as const;

function failedLocation(reason: ApiReason): string {
  return `/?error=${reason}`;
}

async function loadProvider(context: AppContext): Promise<LoadedProvider | 'oidcNotConfigured' | 'oidcDiscoveryFailed'> {
  const { oidc } = await context.appSettings.read();
  const { publicUrl } = context.settings;
  if (oidc === null || publicUrl === undefined) return 'oidcNotConfigured';
  const clientSecret = await openClientSecret(context.sessionKey, oidc);
  if (clientSecret === undefined) return 'oidcNotConfigured';
  const provider = await context.oidc.discoverForFlow(new URL(oidc.issuer));
  if (provider === 'oidcDiscoveryFailed') return provider;
  return { provider, client: { clientId: oidc.clientId, clientSecret }, redirectUri: oidcRedirectUri(publicUrl) };
}

async function startFlow(
  context: AppContext,
  loaded: LoadedProvider,
  purpose: OidcFlowPurpose,
  userId: string | null,
): Promise<StartedFlow> {
  const flow = await beginOidcFlow(context.flows, purpose, userId, context.clock());
  const params = { redirectUri: loaded.redirectUri, state: flow.state, nonce: flow.nonce, codeVerifier: flow.codeVerifier };
  const url = await context.oidc.authorizationUrl(loaded.provider, loaded.client, params);
  return { url, binding: flow.binding };
}

function callbackLocation(outcome: CallbackOutcome): string {
  return typeof outcome === 'string' && outcome !== 'linked' ? failedLocation(outcome) : '/';
}

async function finishFlow(
  context: AppContext,
  flow: OidcFlowRecord,
  loaded: LoadedProvider,
  callback: ProviderCallback,
): Promise<CallbackOutcome> {
  const claims = await context.oidc.completeCallback(loaded.provider, loaded.client, {
    callbackUrl: callback.url,
    redirectUri: loaded.redirectUri,
    expectedState: callback.state,
    expectedNonce: flow.nonce,
    codeVerifier: flow.codeVerifier,
  });
  if (claims === 'oidcRejected') return claims;
  const now = context.clock();
  if (flow.purpose === 'signIn') {
    return signInWithOidc({ identities: context.identities, settings: context.appSettings, setup: context.setup, now }, claims);
  }
  if (flow.userId === null) return 'oidcFlowInvalid';
  return context.identities.link(flow.userId, claims.issuer, claims.subject, now);
}

async function completeCallback(context: AppContext, { request, binding }: CallbackInput): Promise<CallbackOutcome> {
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const stateHash = state === null ? undefined : hashSessionToken(state);
  const bindingHash = binding === undefined ? undefined : hashSessionToken(binding);
  if (state === null || stateHash === undefined || bindingHash === undefined) return 'oidcFlowInvalid';
  const flow = await context.flows.consume(stateHash, bindingHash, context.clock());
  if (flow === undefined) return 'oidcFlowInvalid';
  if (flow.purpose === 'link' && !linkMayProceed(flow.userId, (await resolveSession(context, request))?.user)) {
    return 'oidcFlowInvalid';
  }
  const loaded = await loadProvider(context);
  if (typeof loaded === 'string') return loaded;
  return finishFlow(context, flow, loaded, { url, state });
}

export function createOidcRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>()
    .get(
      '/start',
      describeRoute({
        summary: 'Start an OIDC sign-in in the browser',
        security: [],
        responses: redirectResponses('Redirect to the provider, or to /?error=<reason>'),
      }),
      async (c) => {
        const loaded = await loadProvider(context);
        if (typeof loaded === 'string') {
          clearOidcCookie(c);
          return c.redirect(failedLocation(loaded), 302);
        }
        const { url, binding } = await startFlow(context, loaded, 'signIn', null);
        setOidcCookie(c, binding);
        return c.redirect(url.href, 302);
      },
    )
    .get(
      '/callback',
      describeRoute({
        summary: 'Finish an OIDC sign-in or link at the provider redirect',
        security: [],
        parameters: callbackParameters,
        responses: redirectResponses('Redirect to / when signed in or linked, or to /?error=<reason>'),
      }),
      async (c) => {
        const outcome = await completeCallback(context, { request: c.req.raw, binding: readOidcCookie(c) });
        const started = typeof outcome !== 'object' || (await startSession(c, context, outcome));
        clearOidcCookie(c);
        return c.redirect(callbackLocation(started ? outcome : 'accountDisabled'), 302);
      },
    )
    .post(
      '/link',
      describeRoute({
        summary: 'Start linking an OIDC identity to the signed-in user, confirmed with the current password',
        requestBody: requiredJsonBody,
        responses: {
          200: describedJson('Authorization URL to open in the browser', linkStartResponse),
          ...failureResponses(...sessionFailures, 'oidcNotConfigured', 'oidcDiscoveryFailed', 'currentPasswordRejected', 'tooManyAttempts'),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(linkBody),
      async (c) => {
        const loaded = await loadProvider(context);
        if (typeof loaded === 'string') return fail(c, loaded);
        const caller = { user: c.var.user, ip: rateLimitAddress(c.var.clientIp) };
        const confirmed = await confirmCurrentPassword(context.throttle, caller, c.req.valid('json').current);
        if (confirmed !== 'accepted') return fail(c, confirmed);
        const { url, binding } = await startFlow(context, loaded, 'link', c.var.user.id);
        setOidcCookie(c, binding);
        return c.json({ url: url.href }, 200);
      },
    )
    .delete(
      '/link',
      describeRoute({
        summary: 'Unlink the OIDC identity of the signed-in user',
        description: bodylessWrite,
        responses: { 204: { description: 'Identity unlinked' }, ...failureResponses(...sessionFailures, 'lastSignInMethod') },
      }),
      writes,
      signedIn,
      async (c) => {
        const result = await context.identities.unlink(c.var.user.id);
        return result === 'unlinked' ? c.body(null, 204) : fail(c, result);
      },
    );
}

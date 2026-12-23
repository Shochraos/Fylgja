import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { OidcSettings } from '../auth/auth-store';
import { type OidcUpdate, openClientSecret, parseOidcUpdate, prepareOidc } from '../auth/oidc-settings';
import { isValidProductId } from '../banking/fints/ing-profile';
import { changedConfig, type SettingsChange } from '../config/settings-change';
import { adminFailures, adminGuard } from './admin-guard';
import { adminSettingsResponse, settingsBody } from './admin-schemas';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { jsonBody, jsonObject } from './json-body';
import { requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { sessionGuard } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

interface SettingsUpdate {
  readonly registrationOpen?: boolean;
  readonly oidc?: OidcUpdate | null;
  readonly productId?: string | null;
  readonly forecastModel?: boolean;
}

type Body = Readonly<Record<string, unknown>>;

const updatableKeys = new Set(['registrationOpen', 'oidc', 'productId', 'forecastModel']);

function parseProductId(value: unknown): string | null | 'invalidRequest' {
  if (value === null) return null;
  return isValidProductId(value) ? value : 'invalidRequest';
}

export function parseSettingsUpdate(body: Body): SettingsUpdate | 'invalidRequest' {
  if (Object.keys(body).some((key) => !updatableKeys.has(key))) return 'invalidRequest';
  const { registrationOpen, forecastModel } = body;
  if (registrationOpen !== undefined && typeof registrationOpen !== 'boolean') return 'invalidRequest';
  if (forecastModel !== undefined && typeof forecastModel !== 'boolean') return 'invalidRequest';
  const oidc = body.oidc === undefined ? undefined : parseOidcUpdate(body.oidc);
  const productId = body.productId === undefined ? undefined : parseProductId(body.productId);
  if (oidc === 'invalidRequest' || productId === 'invalidRequest') return 'invalidRequest';
  return {
    ...(registrationOpen === undefined ? {} : { registrationOpen }),
    ...(oidc === undefined ? {} : { oidc }),
    ...(productId === undefined ? {} : { productId }),
    ...(forecastModel === undefined ? {} : { forecastModel }),
  };
}

async function settingsChange(
  context: AppContext,
  update: SettingsUpdate,
): Promise<SettingsChange | 'publicUrlMissing' | 'oidcDiscoveryFailed'> {
  const { oidc, ...rest } = update;
  if (oidc === undefined) return rest;
  const deps = {
    sessionKey: context.sessionKey,
    publicUrl: context.settings.publicUrl,
    discover: (issuer: URL) => context.oidc.discover(issuer),
  };
  const plan = await prepareOidc(deps, oidc);
  return typeof plan === 'string' ? plan : { ...rest, oidc: plan };
}

async function oidcJson(context: AppContext, oidc: OidcSettings | null) {
  if (oidc === null) return null;
  const clientSecretSet = (await openClientSecret(context.sessionKey, oidc)) !== undefined;
  return { issuer: oidc.issuer, clientId: oidc.clientId, label: oidc.label, clientSecretSet };
}

export function createAdminSettingsRoutes(context: AppContext) {
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'Show the instance settings',
        responses: { 200: describedJson('Instance settings', adminSettingsResponse), ...failureResponses(...adminFailures) },
      }),
      signedIn,
      adminGuard,
      async (c) => {
        const config = context.config.current();
        return c.json(
          {
            registrationOpen: config.registrationOpen,
            oidc: await oidcJson(context, config.oidc),
            productId: config.productId,
            forecastModel: config.forecastModel,
            publicUrl: context.settings.publicUrl?.origin ?? null,
          },
          200,
        );
      },
    )
    .put(
      '/',
      describeRoute({
        summary: 'Change registration, the OIDC provider, the FinTS product ID and the switch for the forecast model',
        requestBody: requiredJsonBody,
        responses: {
          204: { description: 'Settings saved' },
          ...failureResponses(...writeFailures, 'publicUrlMissing', 'oidcDiscoveryFailed', 'settingsWriteFailed', ...adminFailures),
        },
      }),
      writeGuards(context.settings.publicUrl),
      signedIn,
      adminGuard,
      jsonObject,
      jsonBody(settingsBody),
      async (c) => {
        const parsed = parseSettingsUpdate(c.req.valid('json'));
        if (parsed === 'invalidRequest') return fail(c, parsed);
        const change = await settingsChange(context, parsed);
        if (typeof change === 'string') return fail(c, change);
        const saved = await context.config.update((current) => changedConfig(context.sessionKey, current, change));
        if (saved !== 'saved') return fail(c, saved);
        return c.body(null, 204);
      },
    );
}

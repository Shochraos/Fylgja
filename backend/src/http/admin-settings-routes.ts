import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { OidcSettings } from '../auth/auth-store';
import { type OidcUpdate, openClientSecret, parseOidcUpdate, saveOidcSettings } from '../auth/oidc-settings';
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
}

const updatableKeys = new Set(['registrationOpen', 'oidc']);

export function parseSettingsUpdate(body: Readonly<Record<string, unknown>>): SettingsUpdate | 'invalidRequest' {
  if (Object.keys(body).some((key) => !updatableKeys.has(key))) return 'invalidRequest';
  const { registrationOpen } = body;
  if (registrationOpen !== undefined && typeof registrationOpen !== 'boolean') return 'invalidRequest';
  const oidc = body.oidc === undefined ? undefined : parseOidcUpdate(body.oidc);
  if (oidc === 'invalidRequest') return oidc;
  return { ...(registrationOpen === undefined ? {} : { registrationOpen }), ...(oidc === undefined ? {} : { oidc }) };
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
        const settings = await context.appSettings.read();
        return c.json(
          {
            registrationOpen: settings.registrationOpen,
            oidc: await oidcJson(context, settings.oidc),
            publicUrl: context.settings.publicUrl?.origin ?? null,
          },
          200,
        );
      },
    )
    .put(
      '/',
      describeRoute({
        summary: 'Change registration and the OIDC provider',
        requestBody: requiredJsonBody,
        responses: {
          204: { description: 'Settings saved' },
          ...failureResponses(...writeFailures, 'publicUrlMissing', 'oidcDiscoveryFailed', ...adminFailures),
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
        if (parsed.oidc !== undefined) {
          const deps = {
            settings: context.appSettings,
            discover: (issuer: URL) => context.oidc.discover(issuer),
            sessionKey: context.sessionKey,
            publicUrl: context.settings.publicUrl,
            now: context.clock(),
          };
          const saved = await saveOidcSettings(deps, parsed.oidc);
          if (saved !== 'saved') return fail(c, saved);
        }
        if (parsed.registrationOpen !== undefined) await context.appSettings.setRegistrationOpen(parsed.registrationOpen, context.clock());
        return c.body(null, 204);
      },
    );
}

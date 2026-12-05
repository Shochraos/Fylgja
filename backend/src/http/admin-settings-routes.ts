import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { OidcSettings } from '../auth/auth-store';
import { type OidcUpdate, openClientSecret, parseOidcUpdate, prepareOidc } from '../auth/oidc-settings';
import { isValidProductId } from '../banking/fints/ing-profile';
import { changedConfig, type SettingsChange, type SyncChange } from '../config/settings-change';
import { formatClockTime, parseClockTime, type SyncTime } from '../sync-jobs/sync-time';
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
  readonly sync?: SyncChange;
  readonly productId?: string | null;
}

type Body = Readonly<Record<string, unknown>>;

const updatableKeys = new Set(['registrationOpen', 'oidc', 'sync', 'productId']);
const syncKeys = new Set(['enabled', 'time']);

function isBody(value: unknown): value is Body {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clockTime(value: unknown): SyncTime | 'invalidRequest' {
  return (typeof value === 'string' ? parseClockTime(value) : undefined) ?? 'invalidRequest';
}

function parseSyncChange(value: unknown): SyncChange | 'invalidRequest' {
  if (!isBody(value)) return 'invalidRequest';
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.some((key) => !syncKeys.has(key))) return 'invalidRequest';
  const { enabled } = value;
  if (enabled !== undefined && typeof enabled !== 'boolean') return 'invalidRequest';
  const time = value.time === undefined ? undefined : clockTime(value.time);
  if (time === 'invalidRequest') return time;
  return { ...(enabled === undefined ? {} : { enabled }), ...(time === undefined ? {} : { time }) };
}

function parseProductId(value: unknown): string | null | 'invalidRequest' {
  if (value === null) return null;
  return isValidProductId(value) ? value : 'invalidRequest';
}

export function parseSettingsUpdate(body: Body): SettingsUpdate | 'invalidRequest' {
  if (Object.keys(body).some((key) => !updatableKeys.has(key))) return 'invalidRequest';
  const { registrationOpen } = body;
  if (registrationOpen !== undefined && typeof registrationOpen !== 'boolean') return 'invalidRequest';
  const oidc = body.oidc === undefined ? undefined : parseOidcUpdate(body.oidc);
  const sync = body.sync === undefined ? undefined : parseSyncChange(body.sync);
  const productId = body.productId === undefined ? undefined : parseProductId(body.productId);
  if (oidc === 'invalidRequest' || sync === 'invalidRequest' || productId === 'invalidRequest') return 'invalidRequest';
  return {
    ...(registrationOpen === undefined ? {} : { registrationOpen }),
    ...(oidc === undefined ? {} : { oidc }),
    ...(sync === undefined ? {} : { sync }),
    ...(productId === undefined ? {} : { productId }),
  };
}

async function settingsChange(
  context: AppContext,
  update: SettingsUpdate,
): Promise<SettingsChange | 'invalidRequest' | 'publicUrlMissing' | 'oidcDiscoveryFailed'> {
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
            sync: { enabled: config.sync.enabled, time: formatClockTime(config.sync.time) },
            productId: config.productId,
            publicUrl: context.settings.publicUrl?.origin ?? null,
          },
          200,
        );
      },
    )
    .put(
      '/',
      describeRoute({
        summary: 'Change registration, the OIDC provider, the scheduled sync and the FinTS product ID',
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

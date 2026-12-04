import type { OidcSettings } from '../auth/auth-store';
import { type OidcUpdate, parseOidcUpdate, saveOidcSettings } from '../auth/oidc-settings';
import { failure, jsonResponse, noContent } from './json-response';
import { readJsonBody } from './request-body';
import type { RouteContext, RouteSpec } from './route-spec';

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

function oidcJson(oidc: OidcSettings | null) {
  return oidc === null ? null : { issuer: oidc.issuer, clientId: oidc.clientId, label: oidc.label, clientSecretSet: true };
}

async function read({ app }: RouteContext): Promise<Response> {
  const settings = await app.appSettings.read();
  return jsonResponse({
    registrationOpen: settings.registrationOpen,
    oidc: oidcJson(settings.oidc),
    publicUrl: app.settings.publicUrl?.origin ?? null,
  });
}

async function update({ app, request }: RouteContext): Promise<Response> {
  const body = await readJsonBody(request);
  const parsed = typeof body === 'string' ? body : parseSettingsUpdate(body);
  if (typeof parsed === 'string') return failure(parsed);
  if (parsed.oidc !== undefined) {
    const deps = {
      settings: app.appSettings,
      discover: (issuer: URL) => app.oidc.discover(issuer),
      sessionKey: app.sessionKey,
      publicUrl: app.settings.publicUrl,
      now: app.clock(),
    };
    const saved = await saveOidcSettings(deps, parsed.oidc);
    if (saved !== 'saved') return failure(saved);
  }
  if (parsed.registrationOpen !== undefined) await app.appSettings.setRegistrationOpen(parsed.registrationOpen, app.clock());
  return noContent();
}

export const adminSettingsRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/admin/settings', access: 'admin', handler: read },
  { method: 'PUT', path: '/api/admin/settings', access: 'admin', handler: update },
];

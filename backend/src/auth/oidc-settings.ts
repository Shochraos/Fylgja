import { openText, sealText } from '../crypto/sealed-text';
import type { OidcSettings, SettingsStore } from './auth-store';
import type { OidcProvider } from './oidc-client';
import { isValidOidcClientSecret, parseOidcClientId, parseOidcIssuer, parseOidcLabel } from './oidc-fields';

export interface OidcUpdate {
  readonly issuer: URL;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly label: string;
}

export type OidcSave = 'saved' | 'invalidRequest' | 'publicUrlMissing' | 'oidcDiscoveryFailed';

export interface OidcSaveDeps {
  readonly settings: SettingsStore;
  readonly discover: (issuer: URL) => Promise<OidcProvider | 'oidcDiscoveryFailed'>;
  readonly sessionKey: CryptoKey;
  readonly publicUrl: URL | undefined;
  readonly now: Date;
}

const secretAssociatedData = 'oidc-client-secret';
const oidcKeys = new Set(['issuer', 'clientId', 'clientSecret', 'label']);

export function parseOidcUpdate(value: unknown): OidcUpdate | null | 'invalidRequest' {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return 'invalidRequest';
  const body = value as Readonly<Record<string, unknown>>;
  if (Object.keys(body).some((key) => !oidcKeys.has(key))) return 'invalidRequest';
  const issuer = parseOidcIssuer(body.issuer);
  const clientId = parseOidcClientId(body.clientId);
  const label = parseOidcLabel(body.label);
  if (issuer === undefined || clientId === undefined || label === undefined) return 'invalidRequest';
  if (body.clientSecret === undefined) return { issuer, clientId, label };
  const { clientSecret } = body;
  return isValidOidcClientSecret(clientSecret) ? { issuer, clientId, clientSecret, label } : 'invalidRequest';
}

export function oidcRedirectUri(publicUrl: URL): string {
  return `${publicUrl.origin}/api/auth/oidc/callback`;
}

export async function openClientSecret(key: CryptoKey, oidc: OidcSettings): Promise<string | undefined> {
  const opened = await openText(key, secretAssociatedData, oidc.clientSecretCiphertext);
  return opened.kind === 'opened' ? opened.text : undefined;
}

function sameProvider(stored: OidcSettings | null, update: OidcUpdate): stored is OidcSettings {
  return stored !== null && stored.issuer === update.issuer.href && stored.clientId === update.clientId;
}

async function secretCiphertext(deps: OidcSaveDeps, update: OidcUpdate): Promise<Uint8Array | undefined> {
  if (update.clientSecret !== undefined) return sealText(deps.sessionKey, secretAssociatedData, update.clientSecret);
  const stored = (await deps.settings.read()).oidc;
  if (!sameProvider(stored, update)) return undefined;
  const readable = (await openClientSecret(deps.sessionKey, stored)) !== undefined;
  return readable ? stored.clientSecretCiphertext : undefined;
}

export async function saveOidcSettings(deps: OidcSaveDeps, update: OidcUpdate | null): Promise<OidcSave> {
  if (update === null) {
    await deps.settings.setOidc(null, deps.now);
    return 'saved';
  }
  if (deps.publicUrl === undefined) return 'publicUrlMissing';
  const clientSecretCiphertext = await secretCiphertext(deps, update);
  if (clientSecretCiphertext === undefined) return 'invalidRequest';
  if ((await deps.discover(update.issuer)) === 'oidcDiscoveryFailed') return 'oidcDiscoveryFailed';
  const oidc = { issuer: update.issuer.href, clientId: update.clientId, clientSecretCiphertext, label: update.label };
  await deps.settings.setOidc(oidc, deps.now);
  return 'saved';
}

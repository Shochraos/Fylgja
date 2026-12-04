import { openText, sealText } from '../crypto/sealed-text';
import type { OidcSettings, SettingsStore } from './auth-store';
import type { OidcProvider } from './oidc-client';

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
const issuerMaximum = 2048;
const clientIdMaximum = 255;
const clientSecretMaximum = 1024;
const labelMaximum = 100;

function boundedText(value: unknown, maximum: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const length = [...trimmed].length;
  return length >= 1 && length <= maximum ? trimmed : undefined;
}

const loopbackHosts = ['localhost', '127.0.0.1'];

function allowedScheme(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.includes(url.hostname));
}

function issuerUrl(value: unknown): URL | undefined {
  const text = boundedText(value, issuerMaximum);
  if (text === undefined || !URL.canParse(text)) return undefined;
  const url = new URL(text);
  const plain = url.username === '' && url.password === '' && url.search === '' && url.hash === '';
  return plain && allowedScheme(url) ? url : undefined;
}

export function parseOidcUpdate(value: unknown): OidcUpdate | null | 'invalidRequest' {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return 'invalidRequest';
  const body = value as Readonly<Record<string, unknown>>;
  if (Object.keys(body).some((key) => !oidcKeys.has(key))) return 'invalidRequest';
  const issuer = issuerUrl(body.issuer);
  const clientId = boundedText(body.clientId, clientIdMaximum);
  const label = boundedText(body.label, labelMaximum);
  if (issuer === undefined || clientId === undefined || label === undefined) return 'invalidRequest';
  if (body.clientSecret === undefined) return { issuer, clientId, label };
  const { clientSecret } = body;
  const secretValid = typeof clientSecret === 'string' && clientSecret.length >= 1 && clientSecret.length <= clientSecretMaximum;
  return secretValid ? { issuer, clientId, clientSecret, label } : 'invalidRequest';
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

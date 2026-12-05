import { openText, sealText } from '../crypto/sealed-text';
import type { OidcSettings } from './auth-store';
import type { OidcProvider } from './oidc-client';
import { isValidOidcClientSecret, parseOidcClientId, parseOidcIssuer, parseOidcLabel } from './oidc-fields';

export interface OidcUpdate {
  readonly issuer: URL;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly label: string;
}

export type OidcPlan =
  | { readonly kind: 'clear' }
  | { readonly kind: 'set'; readonly oidc: OidcSettings }
  | { readonly kind: 'keepSecret'; readonly issuer: string; readonly clientId: string; readonly label: string };

export interface OidcPrepareDeps {
  readonly sessionKey: CryptoKey;
  readonly publicUrl: URL | undefined;
  readonly discover: (issuer: URL) => Promise<OidcProvider | 'oidcDiscoveryFailed'>;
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

async function planFor(sessionKey: CryptoKey, update: OidcUpdate): Promise<OidcPlan> {
  const issuer = update.issuer.href;
  const { clientId, label, clientSecret } = update;
  if (clientSecret === undefined) return { kind: 'keepSecret', issuer, clientId, label };
  const clientSecretCiphertext = await sealText(sessionKey, secretAssociatedData, clientSecret);
  return { kind: 'set', oidc: { issuer, clientId, clientSecretCiphertext, label } };
}

export async function prepareOidc(
  deps: OidcPrepareDeps,
  update: OidcUpdate | null,
): Promise<OidcPlan | 'invalidRequest' | 'publicUrlMissing' | 'oidcDiscoveryFailed'> {
  if (update === null) return { kind: 'clear' };
  if (deps.publicUrl === undefined) return 'publicUrlMissing';
  if ((await deps.discover(update.issuer)) === 'oidcDiscoveryFailed') return 'oidcDiscoveryFailed';
  return planFor(deps.sessionKey, update);
}

async function keptSecret(
  sessionKey: CryptoKey,
  stored: OidcSettings | null,
  plan: OidcPlan & { kind: 'keepSecret' },
): Promise<OidcSettings | 'invalidRequest'> {
  if (stored === null || stored.issuer !== plan.issuer || stored.clientId !== plan.clientId) return 'invalidRequest';
  if ((await openClientSecret(sessionKey, stored)) === undefined) return 'invalidRequest';
  const { issuer, clientId, label } = plan;
  return { issuer, clientId, clientSecretCiphertext: stored.clientSecretCiphertext, label };
}

export async function applyOidcPlan(
  sessionKey: CryptoKey,
  stored: OidcSettings | null,
  plan: OidcPlan,
): Promise<OidcSettings | null | 'invalidRequest'> {
  if (plan.kind === 'clear') return null;
  if (plan.kind === 'set') return plan.oidc;
  return keptSecret(sessionKey, stored, plan);
}

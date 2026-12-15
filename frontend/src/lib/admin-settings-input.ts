import type { AdminSettings } from './admin-settings';

// The browser's checks of the instance settings before they are sent. They
// mirror the server's rules (backend/src/banking/fints/ing-profile.ts and
// backend/src/auth/oidc-fields.ts), so a typo gets a message under its field
// instead of the server's general refusal; the server still checks everything.

const productIdPattern = /^[A-Za-z0-9_-]{1,25}$/;
const loopbackHosts = ['localhost', '127.0.0.1'];

export const productIdMessage = 'Use 1 to 25 letters, digits, _ or -.';

export function isProductId(value: string): boolean {
  return productIdPattern.test(value);
}

export type OidcField = 'issuer' | 'clientId' | 'clientSecret' | 'label';

export interface OidcDraft {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly label: string;
}

export type OidcProblems = Partial<Record<OidcField, string>>;

const length = (text: string) => [...text].length;

function isIssuer(text: string): boolean {
  if (text === '' || length(text) > 2048 || !URL.canParse(text)) return false;
  const url = new URL(text);
  const plain = url.username === '' && url.password === '' && url.search === '' && url.hash === '';
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.includes(url.hostname));
  return plain && secure;
}

/** The issuer as the server stores it: the parsed URL, or the trimmed text when it does not parse. */
export function storedIssuerOf(issuer: string): string {
  const text = issuer.trim();
  return URL.canParse(text) ? new URL(text).href : text;
}

/**
 * Whether a save must carry the client secret: nothing is saved yet, the saved
 * secret no longer opens with the server's key, or the issuer or the client ID
 * changes, so the saved secret would go to another provider or client.
 */
export function secretRequired(stored: AdminSettings['oidc'], draft: Pick<OidcDraft, 'issuer' | 'clientId'>): boolean {
  if (stored === null || !stored.clientSecretSet) return true;
  return storedIssuerOf(draft.issuer) !== stored.issuer || draft.clientId.trim() !== stored.clientId;
}

/** A message for each field the server would refuse; empty when the draft can be sent. */
export function oidcProblems(draft: OidcDraft, needsSecret: boolean): OidcProblems {
  const clientId = draft.clientId.trim();
  const label = draft.label.trim();
  return {
    ...(isIssuer(draft.issuer.trim()) ? {} : { issuer: 'Enter the issuer as an https:// address without a query or #fragment.' }),
    ...(clientId !== '' && length(clientId) <= 255 ? {} : { clientId: 'Enter a client ID of up to 255 characters.' }),
    ...(needsSecret && draft.clientSecret === '' ? { clientSecret: 'Enter the client secret.' } : {}),
    ...(draft.clientSecret.length > 1024 ? { clientSecret: 'Enter a client secret of up to 1024 characters.' } : {}),
    ...(label !== '' && length(label) <= 100 ? {} : { label: 'Enter a name of up to 100 characters.' }),
  };
}

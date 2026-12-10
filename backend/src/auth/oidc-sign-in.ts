import type { IdentityStore, OidcFlowPurpose, OidcFlowStore, SettingsStore, SetupStore, UserRecord } from './auth-store';
import { displayNameMaximum } from './display-name';
import type { OidcClaims } from './oidc-client';
import { isRegistrationOpen } from './registration';
import { newSessionToken } from './session-token';
import { usernameFromClaim } from './username-policy';

export const oidcFlowLifetimeMs = 600_000;

const maximumUsernameAttempts = 100;
const usernameMaximum = 64;

export interface StartedFlow {
  readonly state: string;
  readonly binding: string;
  readonly nonce: string;
  readonly codeVerifier: string;
}

export type OidcSignIn = UserRecord | 'accountDisabled' | 'registrationClosed' | 'usernameTaken' | 'identityInUse';

export async function beginOidcFlow(
  flows: OidcFlowStore,
  purpose: OidcFlowPurpose,
  userId: string | null,
  now: Date,
): Promise<StartedFlow> {
  const state = newSessionToken();
  const binding = newSessionToken();
  const nonce = newSessionToken().token;
  const codeVerifier = newSessionToken().token;
  const expiresAt = new Date(now.getTime() + oidcFlowLifetimeMs);
  await flows.create({ stateHash: state.hash, bindingHash: binding.hash, nonce, codeVerifier, purpose, userId, expiresAt }, now);
  return { state: state.token, binding: binding.token, nonce, codeVerifier };
}

export function candidateUsername(base: string, attempt: number): string {
  if (attempt === 1) return base;
  const suffix = `-${attempt}`;
  return `${base.slice(0, usernameMaximum - suffix.length)}${suffix}`;
}

function displayNameOf(name: unknown, username: string): string {
  if (typeof name !== 'string') return username;
  const trimmed = [...name.trim()].slice(0, displayNameMaximum).join('');
  return trimmed.length === 0 ? username : trimmed;
}

async function knownUser(identities: IdentityStore, claims: OidcClaims): Promise<UserRecord | 'accountDisabled' | undefined> {
  const known = await identities.findUser(claims.issuer, claims.subject);
  return known?.disabled === true ? 'accountDisabled' : known;
}

async function registerOidcUser(identities: IdentityStore, claims: OidcClaims, now: Date): Promise<OidcSignIn> {
  const base = usernameFromClaim(claims.preferredUsername);
  for (let attempt = 1; attempt <= maximumUsernameAttempts; attempt += 1) {
    const username = candidateUsername(base, attempt);
    const user = { username, displayName: displayNameOf(claims.name, username), passwordHash: null, isAdmin: false };
    const created = await identities.createUser(user, { issuer: claims.issuer, subject: claims.subject }, now);
    if (created === 'identityInUse') return (await knownUser(identities, claims)) ?? created;
    if (created !== 'usernameTaken') return created;
  }
  return 'usernameTaken';
}

export async function signInWithOidc(
  deps: { readonly identities: IdentityStore; readonly settings: SettingsStore; readonly setup: SetupStore; readonly now: Date },
  claims: OidcClaims,
): Promise<OidcSignIn> {
  const known = await knownUser(deps.identities, claims);
  if (known !== undefined) return known;
  if (!(await isRegistrationOpen(deps))) return 'registrationClosed';
  return registerOidcUser(deps.identities, claims, deps.now);
}

export function linkMayProceed(flowUserId: string | null, sessionUser: UserRecord | undefined): flowUserId is string {
  return flowUserId !== null && sessionUser?.id === flowUserId && !sessionUser.mustChangePassword;
}

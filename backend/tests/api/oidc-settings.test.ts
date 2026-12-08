import { expect, test } from 'bun:test';
import type { OidcSettings } from '../../src/auth/auth-store';
import type { OidcProvider } from '../../src/auth/oidc-client';
import {
  applyOidcPlan,
  type OidcPlan,
  type OidcPrepareDeps,
  oidcRedirectUri,
  openClientSecret,
  parseOidcUpdate,
  prepareOidc,
} from '../../src/auth/oidc-settings';
import { openText, sealText } from '../../src/crypto/sealed-text';
import { newKey } from '../fixtures/postgres-store';

const publicUrl = new URL('https://finance.example.test');
const issuer = new URL('https://id.example.test/realms/home');
const provider = { issuer: issuer.href, server: { issuer: issuer.href } } as OidcProvider;

async function deps(overrides: Partial<OidcPrepareDeps> = {}): Promise<OidcPrepareDeps> {
  return { discover: async () => provider, sessionKey: await newKey(), publicUrl, ...overrides };
}

async function storedUnder(sessionKey: CryptoKey, secret: string, clientId = 'old'): Promise<OidcSettings> {
  const clientSecretCiphertext = await sealText(sessionKey, 'oidc-client-secret', secret);
  return { issuer: issuer.href, clientId, clientSecretCiphertext, label: 'Old' };
}

test('parseOidcUpdate accepts a complete configuration and null', () => {
  expect(parseOidcUpdate(null)).toBeNull();
  expect(parseOidcUpdate({ issuer: ' https://id.example.test ', clientId: ' app ', clientSecret: ' s ', label: ' Company ' })).toEqual({
    issuer: new URL('https://id.example.test/'),
    clientId: 'app',
    clientSecret: ' s ',
    label: 'Company',
  });
  expect(parseOidcUpdate({ issuer: 'https://id.example.test', clientId: 'app', label: 'Company' })).toEqual({
    issuer: new URL('https://id.example.test/'),
    clientId: 'app',
    label: 'Company',
  });
});

test('parseOidcUpdate accepts plain HTTP only for loopback issuers', () => {
  const body = { clientId: 'app', label: 'Company' };
  expect(parseOidcUpdate({ ...body, issuer: 'http://127.0.0.1:8081' })).toEqual({ ...body, issuer: new URL('http://127.0.0.1:8081/') });
  expect(parseOidcUpdate({ ...body, issuer: 'http://localhost:8081/realm' })).toEqual({
    ...body,
    issuer: new URL('http://localhost:8081/realm'),
  });
  expect(parseOidcUpdate({ ...body, issuer: 'http://id.example.test' })).toBe('invalidRequest');
  expect(parseOidcUpdate({ ...body, issuer: 'http://10.0.0.1' })).toBe('invalidRequest');
});

test('parseOidcUpdate refuses malformed configurations', () => {
  const valid = { issuer: 'https://id.example.test', clientId: 'app', clientSecret: 'secret', label: 'Company' };
  for (const value of [
    undefined,
    'x',
    [],
    { ...valid, extra: 1 },
    { ...valid, issuer: 'not a url' },
    { ...valid, issuer: 'ftp://id.example.test' },
    { ...valid, issuer: 'https://user:pw@id.example.test' },
    { ...valid, issuer: 'https://id.example.test/?a=1' },
    { ...valid, issuer: 'https://id.example.test/#x' },
    { ...valid, clientId: '' },
    { ...valid, clientId: 'x'.repeat(256) },
    { ...valid, label: '  ' },
    { ...valid, label: 'x'.repeat(101) },
    { ...valid, label: 'x\ud800y' },
    { ...valid, clientId: 'app\udc00' },
    { ...valid, issuer: 'https://id.example.test/\ud800' },
    { ...valid, clientSecret: '' },
    { ...valid, clientSecret: 7 },
    { ...valid, clientSecret: 'x'.repeat(1025) },
    { ...valid, clientSecret: 'x\ud800' },
  ]) {
    expect(parseOidcUpdate(value)).toBe('invalidRequest');
  }
});

test('builds the redirect URI from the public URL origin', () => {
  expect(oidcRedirectUri(publicUrl)).toBe('https://finance.example.test/api/auth/oidc/callback');
});

test('prepares a new secret sealed under its own associated data', async () => {
  const d = await deps();
  const plan = await prepareOidc(d, { issuer, clientId: 'app', clientSecret: 'top-secret', label: 'Company' });
  if (typeof plan === 'string' || plan.kind !== 'set') throw new Error('not a set plan');
  expect(plan.oidc).toMatchObject({ issuer: issuer.href, clientId: 'app', label: 'Company' });
  expect(Buffer.from(plan.oidc.clientSecretCiphertext).includes(Buffer.from('top-secret'))).toBe(false);
  expect(await openClientSecret(d.sessionKey, plan.oidc)).toBe('top-secret');
  expect((await openText(d.sessionKey, 'another-purpose', plan.oidc.clientSecretCiphertext)).kind).toBe('undecryptable');
  expect(await openClientSecret(await newKey(), plan.oidc)).toBeUndefined();
  expect(await applyOidcPlan(d.sessionKey, null, plan)).toBe(plan.oidc);
});

test('prepares a keep-secret plan when the update omits the secret', async () => {
  const d = await deps();
  expect(await prepareOidc(d, { issuer, clientId: 'app', label: 'Company' })).toEqual({
    kind: 'keepSecret',
    issuer: issuer.href,
    clientId: 'app',
    label: 'Company',
  });
});

test('null prepares a clear plan even without a public URL and without discovery', async () => {
  const seen: string[] = [];
  const d = await deps({
    publicUrl: undefined,
    discover: async (url) => {
      seen.push(url.href);
      return provider;
    },
  });
  const plan = await prepareOidc(d, null);
  expect(plan).toEqual({ kind: 'clear' });
  expect(await applyOidcPlan(d.sessionKey, await storedUnder(d.sessionKey, 'old'), { kind: 'clear' })).toBeNull();
  expect(seen).toEqual([]);
});

test('refuses without a public URL before discovery', async () => {
  const seen: string[] = [];
  const d = await deps({
    publicUrl: undefined,
    discover: async (url) => {
      seen.push(url.href);
      return provider;
    },
  });
  expect(await prepareOidc(d, { issuer, clientId: 'app', clientSecret: 's', label: 'Company' })).toBe('publicUrlMissing');
  expect(await prepareOidc(d, { issuer, clientId: 'app', label: 'Company' })).toBe('publicUrlMissing');
  expect(seen).toEqual([]);
});

test('answers oidcDiscoveryFailed when discovery fails', async () => {
  const seen: string[] = [];
  const d = await deps({
    discover: async (url) => {
      seen.push(url.href);
      return 'oidcDiscoveryFailed';
    },
  });
  expect(await prepareOidc(d, { issuer, clientId: 'app', clientSecret: 's', label: 'Company' })).toBe('oidcDiscoveryFailed');
  expect(await prepareOidc(d, { issuer, clientId: 'app', label: 'Company' })).toBe('oidcDiscoveryFailed');
  expect(seen).toEqual([issuer.href, issuer.href]);
});

test('a keep-secret plan keeps the stored secret for the same issuer and client', async () => {
  const sessionKey = await newKey();
  const stored = await storedUnder(sessionKey, 'kept');
  const plan: OidcPlan = { kind: 'keepSecret', issuer: issuer.href, clientId: 'old', label: 'New' };
  expect(await applyOidcPlan(sessionKey, stored, plan)).toEqual({ ...stored, label: 'New' });
});

test('a keep-secret plan is refused when nothing is stored', async () => {
  const plan: OidcPlan = { kind: 'keepSecret', issuer: issuer.href, clientId: 'app', label: 'Company' };
  expect(await applyOidcPlan(await newKey(), null, plan)).toBe('invalidRequest');
});

test('a keep-secret plan is refused when the stored secret does not open with the current key', async () => {
  const sessionKey = await newKey();
  const foreign = await storedUnder(await newKey(), 'sealed elsewhere', 'app');
  const unknownFormat = { ...foreign, clientSecretCiphertext: Uint8Array.of(2, ...foreign.clientSecretCiphertext.slice(1)) };
  const plan: OidcPlan = { kind: 'keepSecret', issuer: issuer.href, clientId: 'app', label: 'New' };
  for (const stored of [foreign, unknownFormat]) expect(await applyOidcPlan(sessionKey, stored, plan)).toBe('invalidRequest');
});

test('a keep-secret plan is refused when the issuer or client changed', async () => {
  const sessionKey = await newKey();
  const stored = await storedUnder(sessionKey, 'kept');
  const plans: OidcPlan[] = [
    { kind: 'keepSecret', issuer: 'https://other.example.test/', clientId: 'old', label: 'Old' },
    { kind: 'keepSecret', issuer: issuer.href, clientId: 'new', label: 'Old' },
  ];
  for (const plan of plans) expect(await applyOidcPlan(sessionKey, stored, plan)).toBe('invalidRequest');
});

test('has no writing save step', async () => {
  expect(Object.keys(await import('../../src/auth/oidc-settings'))).not.toContain('saveOidcSettings');
});

import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { OidcClient, type OidcProvider } from '../../src/auth/oidc-client';
import { type FakeOidcOptions, type FakeOidcProvider, startFakeOidcProvider } from '../fixtures/fake-oidc-provider';

const redirectUri = 'https://finance.example.test/api/auth/oidc/callback';
const state = 'state-value-0123456789';
const nonce = 'nonce-value-0123456789';
const codeVerifier = 'verifier-0123456789-0123456789-0123456789-0123';
const providers: FakeOidcProvider[] = [];

afterEach(() => {
  for (const provider of providers.splice(0)) provider.stop();
});

async function fake(options: FakeOidcOptions = {}): Promise<FakeOidcProvider> {
  const provider = await startFakeOidcProvider(options);
  providers.push(provider);
  return provider;
}

async function discovered(client: OidcClient, provider: FakeOidcProvider): Promise<OidcProvider> {
  const result = await client.discover(provider.issuer);
  if (result === 'oidcDiscoveryFailed') throw new Error('discovery failed');
  return result;
}

async function exchange(options: FakeOidcOptions, overrides: { state?: string; nonce?: string } = {}) {
  const provider = await fake(options);
  const client = new OidcClient({ allowInsecureRequests: true });
  const found = await discovered(client, provider);
  const config = { clientId: provider.clientId, clientSecret: provider.clientSecret };
  const url = await client.authorizationUrl(found, config, { redirectUri, state, nonce, codeVerifier });
  const callbackUrl = await provider.approve(url, 'subject-1', { preferred_username: 'alice', name: 'Alice' });
  return client.completeCallback(found, config, {
    callbackUrl,
    redirectUri,
    expectedState: overrides.state ?? state,
    expectedNonce: overrides.nonce ?? nonce,
    codeVerifier,
  });
}

test('discovers the provider metadata', async () => {
  const provider = await fake();
  const found = await discovered(new OidcClient({ allowInsecureRequests: true }), provider);
  expect(found.issuer).toBe(provider.issuer.origin);
});

test('refuses plain HTTP discovery unless insecure requests are allowed', async () => {
  const provider = await fake();
  expect(await new OidcClient().discover(provider.issuer)).toBe('oidcDiscoveryFailed');
});

test('an unreachable issuer fails discovery', async () => {
  expect(await new OidcClient({ allowInsecureRequests: true }).discover(new URL('http://127.0.0.1:1/'))).toBe('oidcDiscoveryFailed');
});

test('caches discovery per issuer for ten minutes', async () => {
  const provider = await fake();
  let now = 1_000_000;
  const client = new OidcClient({ allowInsecureRequests: true, clock: () => now });
  const first = await discovered(client, provider);
  provider.stop();
  now += 599_999;
  expect(await client.discover(provider.issuer)).toBe(first);
  now += 1;
  expect(await client.discover(provider.issuer)).toBe('oidcDiscoveryFailed');
});

test('builds an authorization URL with PKCE S256 and the openid profile scope', async () => {
  const provider = await fake();
  const client = new OidcClient({ allowInsecureRequests: true });
  const found = await discovered(client, provider);
  const url = await client.authorizationUrl(
    found,
    { clientId: provider.clientId, clientSecret: provider.clientSecret },
    { redirectUri, state, nonce, codeVerifier },
  );
  expect(`${url.origin}${url.pathname}`).toBe(`${provider.issuer.origin}/authorize`);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: provider.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid profile',
    state,
    nonce,
    code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
});

test('completes the code exchange and returns the identity claims', async () => {
  const claims = await exchange({});
  expect(claims).toEqual({
    issuer: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
    subject: 'subject-1',
    preferredUsername: 'alice',
    name: 'Alice',
  });
});

test('rejects a wrong nonce, issuer, audience or an expired token', async () => {
  expect(await exchange({ nonceOverride: 'other' })).toBe('oidcRejected');
  expect(await exchange({ issuerOverride: 'https://evil.example.test' })).toBe('oidcRejected');
  expect(await exchange({ audienceOverride: 'other-client' })).toBe('oidcRejected');
  expect(await exchange({ expiresInSeconds: -600 })).toBe('oidcRejected');
});

test('rejects a callback whose state does not match', async () => {
  expect(await exchange({}, { state: 'another-state' })).toBe('oidcRejected');
});

test('rejects a token response for a wrong client secret', async () => {
  const provider = await fake();
  const client = new OidcClient({ allowInsecureRequests: true });
  const found = await discovered(client, provider);
  const config = { clientId: provider.clientId, clientSecret: 'wrong' };
  const url = await client.authorizationUrl(found, config, { redirectUri, state, nonce, codeVerifier });
  const callbackUrl = await provider.approve(url, 'subject-1');
  const params = { callbackUrl, redirectUri, expectedState: state, expectedNonce: nonce, codeVerifier };
  expect(await client.completeCallback(found, config, params)).toBe('oidcRejected');
});

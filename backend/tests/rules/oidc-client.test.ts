import { afterEach, expect, test } from 'bun:test';
import { OidcClient } from '../../src/auth/oidc-client';
import { type FakeOidcProvider, startFakeOidcProvider } from '../fixtures/fake-oidc-provider';

const redirectUri = 'https://finance.example.test/api/auth/oidc/callback';
const state = 'state-value-0123456789';
const nonce = 'nonce-value-0123456789';
const codeVerifier = 'verifier-0123456789-0123456789-0123456789-0123';
const providers: FakeOidcProvider[] = [];

afterEach(() => {
  for (const provider of providers.splice(0)) provider.stop();
});

async function exchange(expectedState: string) {
  const provider = await startFakeOidcProvider();
  providers.push(provider);
  const client = new OidcClient({ allowInsecureRequests: true });
  const found = await client.discover(provider.issuer);
  if (found === 'oidcDiscoveryFailed') throw new Error('discovery failed');
  const config = { clientId: provider.clientId, clientSecret: provider.clientSecret };
  const url = await client.authorizationUrl(found, config, { redirectUri, state, nonce, codeVerifier });
  const callbackUrl = await provider.approve(url, 'subject-1', { preferred_username: 'alice', name: 'Alice' });
  const claims = await client.completeCallback(found, config, {
    callbackUrl,
    redirectUri,
    expectedState,
    expectedNonce: nonce,
    codeVerifier,
  });
  return { claims, tokenRequests: provider.tokenRequests() };
}

test('the client refuses a callback whose state does not match the expected one before any token request', async () => {
  expect(await exchange('another-state')).toEqual({ claims: 'oidcRejected', tokenRequests: 0 });
  expect(await exchange(state)).toEqual({
    claims: {
      issuer: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
      subject: 'subject-1',
      preferredUsername: 'alice',
      name: 'Alice',
    },
    tokenRequests: 1,
  });
});

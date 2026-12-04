import { createHash, randomBytes } from 'node:crypto';

export interface FakeOidcOptions {
  readonly issuerOverride?: string;
  readonly audienceOverride?: string;
  readonly nonceOverride?: string;
  readonly expiresInSeconds?: number;
  readonly hostname?: 'localhost' | '127.0.0.1';
}

export interface FakeOidcProvider {
  readonly issuer: URL;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly tokenRequests: () => number;
  approve(authorizationUrl: URL, subject: string, claims?: Record<string, unknown>): Promise<URL>;
  stop(): void;
}

interface Grant {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly nonce: string;
  readonly challenge: string;
  readonly subject: string;
  readonly claims: Record<string, unknown>;
}

const keyId = 'fake-key';

function base64url(bytes: Uint8Array | string): string {
  return Buffer.from(bytes).toString('base64url');
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function signJwt(key: CryptoKey, claims: Record<string, unknown>): Promise<string> {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: keyId }));
  const payload = base64url(JSON.stringify(claims));
  const input = `${header}.${payload}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

function challengeOf(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

function required(params: URLSearchParams, name: string): string {
  const value = params.get(name);
  if (value === null) throw new Error(`missing ${name}`);
  return value;
}

export async function startFakeOidcProvider(options: FakeOidcOptions = {}): Promise<FakeOidcProvider> {
  const keys = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const publicJwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: keyId, alg: 'RS256', use: 'sig' };
  const clientId = 'finance-tracker-test';
  const clientSecret = base64url(randomBytes(24));
  const grants = new Map<string, Grant>();
  let tokenRequests = 0;
  let issuerText = '';

  const token = async (request: Request): Promise<Response> => {
    tokenRequests += 1;
    const form = new URLSearchParams(await request.text());
    const grant = grants.get(form.get('code') ?? '');
    grants.delete(form.get('code') ?? '');
    const clientOk = form.get('client_id') === clientId && form.get('client_secret') === clientSecret;
    if (grant === undefined || !clientOk || grant.clientId !== clientId) return json({ error: 'invalid_grant' }, 400);
    if (form.get('redirect_uri') !== grant.redirectUri) return json({ error: 'invalid_grant' }, 400);
    if (challengeOf(form.get('code_verifier') ?? '') !== grant.challenge) return json({ error: 'invalid_grant' }, 400);
    const now = Math.floor(Date.now() / 1000);
    const exp = now + (options.expiresInSeconds ?? 300);
    const idToken = await signJwt(keys.privateKey, {
      ...grant.claims,
      iss: options.issuerOverride ?? issuerText,
      sub: grant.subject,
      aud: options.audienceOverride ?? clientId,
      iat: Math.min(now, exp) - 60,
      exp,
      nonce: options.nonceOverride ?? grant.nonce,
    });
    return json({ access_token: base64url(randomBytes(16)), token_type: 'Bearer', expires_in: 300, id_token: idToken });
  };

  const server = Bun.serve({
    port: 0,
    hostname: options.hostname ?? '127.0.0.1',
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/.well-known/openid-configuration') {
        return json({
          issuer: issuerText,
          authorization_endpoint: `${issuerText}/authorize`,
          token_endpoint: `${issuerText}/token`,
          jwks_uri: `${issuerText}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
        });
      }
      if (url.pathname === '/jwks') return json({ keys: [publicJwk] });
      if (url.pathname === '/token' && request.method === 'POST') return token(request);
      if (url.pathname === '/authorize') return json({ error: 'interaction_required' }, 400);
      return json({ error: 'not_found' }, 404);
    },
  });
  issuerText = `http://${options.hostname ?? '127.0.0.1'}:${server.port}`;

  const approve = async (authorizationUrl: URL, subject: string, claims: Record<string, unknown> = {}): Promise<URL> => {
    const params = authorizationUrl.searchParams;
    if (required(params, 'code_challenge_method') !== 'S256' || required(params, 'response_type') !== 'code') {
      throw new Error('unexpected authorization request');
    }
    const code = base64url(randomBytes(24));
    const redirectUri = required(params, 'redirect_uri');
    grants.set(code, {
      clientId: required(params, 'client_id'),
      redirectUri,
      nonce: required(params, 'nonce'),
      challenge: required(params, 'code_challenge'),
      subject,
      claims,
    });
    const callback = new URL(redirectUri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', required(params, 'state'));
    return callback;
  };

  return {
    issuer: new URL(issuerText),
    clientId,
    clientSecret,
    tokenRequests: () => tokenRequests,
    approve,
    stop: () => {
      server.stop(true);
    },
  };
}

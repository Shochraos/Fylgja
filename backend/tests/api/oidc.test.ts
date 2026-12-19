import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { OidcClient, type OidcProvider } from '../../src/auth/oidc-client';
import { openClientSecret } from '../../src/auth/oidc-settings';
import { newSessionToken } from '../../src/auth/session-token';
import { defaultAppConfig } from '../../src/config/app-config';
import { openText, sealText } from '../../src/crypto/sealed-text';
import { adminSettingsResponse } from '../../src/http/admin-schemas';
import { authOptionsResponse } from '../../src/http/auth-schemas';
import { type ApiServer, apiServerStart, withServer } from '../fixtures/api-server';
import { seedUser, signIn } from '../fixtures/auth-users';
import { cookieParts } from '../fixtures/cookie-parts';
import { type FakeOidcOptions, type FakeOidcProvider, startFakeOidcProvider } from '../fixtures/fake-oidc-provider';
import {
  callbackPath,
  clearedOidcCookie,
  cookieNamed,
  navigate,
  oidcCookieAttributes,
  oidcRowCounts,
  pair,
  publicUrl,
  saveOidc,
  signInAs,
  startSignIn,
  storeOidc,
} from '../fixtures/oidc-flow';
import { newKey } from '../fixtures/postgres-store';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const start = apiServerStart;
const password = 'a long enough passphrase';
const sessionAttributes = ['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Lax', 'Secure'];
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

let now = start;
let discoveryNow = 1_000_000;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('base64url');
}

function hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function signedInUser(server: ApiServer, response: Response): Promise<Record<string, unknown>> {
  const me = await server.get('/api/auth/me', pair(cookieNamed(response, 'fylgja_session')));
  expect(me.status).toBe(200);
  return ((await me.json()) as { user: Record<string, unknown> }).user;
}

async function withProvider(options: FakeOidcOptions, run: (provider: FakeOidcProvider) => Promise<void>): Promise<void> {
  const provider = await startFakeOidcProvider(options);
  try {
    await run(provider);
  } finally {
    provider.stop();
  }
}

describe.skipIf(!databaseAvailable)('OIDC sign-in', () => {
  const server = sharedServer({
    clock: () => now,
    settings: { publicUrl },
    oidcClient: new OidcClient({ allowInsecureRequests: true, clock: () => discoveryNow }),
  });
  let provider: FakeOidcProvider;
  let admin = '';

  beforeAll(async () => {
    provider = await startFakeOidcProvider();
    await seedUser(server().app, 'root', password, true);
    admin = await signIn(server(), 'root', password);
  });

  afterAll(() => {
    provider.stop();
  });

  beforeEach(async () => {
    now = start;
    discoveryNow = 1_000_000;
    expect(await server().app.config.update(() => defaultAppConfig)).toBe('saved');
    await saveOidc(server(), provider);
  });

  const openRegistration = async () => {
    expect(await server().app.config.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
  };
  const options = async () => {
    const body = await (await server().get('/api/auth/options')).json();
    expect(authOptionsResponse.parse(body)).toEqual(body);
    return body;
  };
  const settings = async () => {
    const body = await (await server().get('/api/admin/settings', admin)).json();
    expect(adminSettingsResponse.parse(body)).toEqual(body);
    return body as { oidc: { clientSecretSet: boolean } | null };
  };

  test('start redirects to the provider with PKCE, stores only hashes of state and binding with a ten-minute expiry and sets the binding cookie', async () => {
    expect(await options()).toEqual({ registration: false, oidc: { label: 'Company' } });
    const response = await navigate(server(), '/api/auth/oidc/start');
    expect(response.status).toBe(302);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
    const location = new URL(response.headers.get('location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(`${provider.issuer.origin}/authorize`);
    const params = Object.fromEntries(location.searchParams);
    expect(response.headers.getSetCookie()).toHaveLength(1);
    const [bindingPair = '', ...bindingAttributes] = cookieParts(cookieNamed(response, 'fylgja_oidc'));
    expect(bindingPair).toMatch(/^fylgja_oidc=[A-Za-z0-9_-]{43}$/);
    expect(bindingAttributes).toEqual(oidcCookieAttributes);
    const binding = bindingPair.slice('fylgja_oidc='.length);
    const [flow]: {
      state_hash: Uint8Array;
      browser_binding_hash: Uint8Array;
      code_verifier: string;
      purpose: string;
      user_id: string | null;
      expires_at: Date;
    }[] = await server().sql`
      select state_hash, browser_binding_hash, code_verifier, purpose, user_id, expires_at from oidc_flows where nonce = ${params.nonce ?? ''}`;
    const verifier = flow?.code_verifier ?? '';
    expect(params).toEqual({
      client_id: provider.clientId,
      redirect_uri: 'https://finance.example.test/api/auth/oidc/callback',
      response_type: 'code',
      scope: 'openid profile',
      state: expect.stringMatching(tokenPattern),
      nonce: expect.stringMatching(tokenPattern),
      code_challenge: sha256(verifier),
      code_challenge_method: 'S256',
    });
    expect(verifier).toMatch(tokenPattern);
    expect(new Set([params.state, params.nonce, verifier, binding]).size).toBe(4);
    expect(Buffer.from(flow?.state_hash ?? []).toString('hex')).toBe(hex(params.state ?? ''));
    expect(Buffer.from(flow?.browser_binding_hash ?? []).toString('hex')).toBe(hex(binding));
    expect(flow).toMatchObject({ purpose: 'signIn', user_id: null, expires_at: new Date(start.getTime() + 600_000) });
  });

  test('a flow is usable for ten minutes and starting a flow removes the expired ones', async () => {
    await openRegistration();
    const inTime = await startSignIn(server());
    const late = await startSignIn(server());
    const inTimeCallback = callbackPath(
      await provider.approve(inTime.authorizationUrl, 'subject-in-time', { preferred_username: 'in-time' }),
    );
    const lateCallback = callbackPath(await provider.approve(late.authorizationUrl, 'subject-late'));
    const tokens = provider.tokenRequests();
    now = new Date(start.getTime() + 600_000 - 1);
    expect((await navigate(server(), inTimeCallback, inTime.oidcCookie)).headers.get('location')).toBe('/');
    now = new Date(start.getTime() + 600_000);
    expect((await navigate(server(), lateCallback, late.oidcCookie)).headers.get('location')).toBe('/?error=oidcFlowInvalid');
    expect(provider.tokenRequests()).toBe(tokens + 1);
    const lateNonce = late.authorizationUrl.searchParams.get('nonce') ?? '';
    expect(await server().sql`select count(*)::int as n from oidc_flows where nonce = ${lateNonce}`).toEqual([{ n: 1 }]);
    const fresh = await startSignIn(server());
    const freshNonce = fresh.authorizationUrl.searchParams.get('nonce') ?? '';
    expect(await server().sql`select nonce from oidc_flows where nonce in (${lateNonce}, ${freshNonce})`).toEqual([{ nonce: freshNonce }]);
    expect(await server().sql`select count(*)::int as n from oidc_flows where expires_at <= ${now}`).toEqual([{ n: 0 }]);
  });

  test('a first sign-in with registration open creates a password-less user linked to the identity, and the identity signs in again while registration is closed', async () => {
    await openRegistration();
    const before = await oidcRowCounts(server());
    const first = await signInAs(server(), provider, 'subject-1', { preferred_username: 'Alice.Smith', name: '  Alice Smith  ' });
    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe('/');
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(cookieParts(cookieNamed(first, 'fylgja_oidc'))).toEqual(clearedOidcCookie);
    const [sessionPair, ...attributes] = cookieParts(cookieNamed(first, 'fylgja_session'));
    expect(sessionPair).toMatch(/^fylgja_session=[A-Za-z0-9_-]{43}$/);
    expect(attributes).toEqual(sessionAttributes);
    const user = await signedInUser(server(), first);
    expect(user).toEqual({
      id: expect.any(String),
      username: 'alice.smith',
      displayName: 'Alice Smith',
      isAdmin: false,
      mustChangePassword: false,
      hasPassword: false,
      passwordChangedAt: null,
    });
    expect(await server().sql`select password_hash, is_admin, disabled_at from users where id = ${user.id as string}`).toEqual([
      { password_hash: null, is_admin: false, disabled_at: null },
    ]);
    expect(await server().sql`select issuer, subject from user_identities where user_id = ${user.id as string}`).toEqual([
      { issuer: provider.issuer.origin, subject: 'subject-1' },
    ]);
    expect(await server().app.config.update((current) => ({ ...current, registrationOpen: false }))).toBe('saved');
    const second = await signInAs(server(), provider, 'subject-1', { preferred_username: 'someone-else' });
    expect(second.headers.get('location')).toBe('/');
    expect((await signedInUser(server(), second)).id).toBe(user.id);
    expect(await oidcRowCounts(server())).toEqual({
      users: before.users + 1,
      sessions: before.sessions + 2,
      identities: before.identities + 1,
    });
    await withProvider({}, async (other) => {
      await saveOidc(server(), other);
      await openRegistration();
      const elsewhere = await signInAs(server(), other, 'subject-1', { preferred_username: 'alice.smith' });
      expect(await signedInUser(server(), elsewhere)).toMatchObject({ username: 'alice.smith-2' });
    });
    expect(await oidcRowCounts(server())).toMatchObject({ users: before.users + 2, identities: before.identities + 2 });
  });

  test('registration closed refuses an unknown identity', async () => {
    const before = await oidcRowCounts(server());
    const response = await signInAs(server(), provider, 'subject-unknown');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/?error=registrationClosed');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(cookieNamed(response, 'fylgja_session')).toBeUndefined();
    expect(cookieParts(cookieNamed(response, 'fylgja_oidc'))).toEqual(clearedOidcCookie);
    expect(await oidcRowCounts(server())).toEqual(before);
  });

  test('a disabled user is refused', async () => {
    await openRegistration();
    const user = await signedInUser(server(), await signInAs(server(), provider, 'subject-disabled', { preferred_username: 'bob' }));
    await server().sql`update users set disabled_at = now() where id = ${user.id as string}`;
    const response = await signInAs(server(), provider, 'subject-disabled');
    expect(response.headers.get('location')).toBe('/?error=accountDisabled');
    expect(cookieNamed(response, 'fylgja_session')).toBeUndefined();
    expect(await server().sql`select count(*)::int as n from sessions where user_id = ${user.id as string}`).toEqual([{ n: 1 }]);
  });

  test('a user disabled while the callback runs gets no session', async () => {
    await openRegistration();
    const user = await signedInUser(server(), await signInAs(server(), provider, 'subject-straddle', { preferred_username: 'straddler' }));
    const { sessions } = server().app;
    const create = sessions.create.bind(sessions);
    const spy = spyOn(sessions, 'create').mockImplementationOnce(async (...args: Parameters<typeof create>) => {
      await server().sql`update users set disabled_at = now() where id = ${user.id as string}`;
      return create(...args);
    });
    try {
      const response = await signInAs(server(), provider, 'subject-straddle');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(response.headers.get('location')).toBe('/?error=accountDisabled');
      expect(cookieNamed(response, 'fylgja_session')).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(await server().sql`select count(*)::int as n from sessions where user_id = ${user.id as string}`).toEqual([{ n: 1 }]);
  });

  test('a new identity takes its username from the claims, with a numeric suffix within 64 characters on a collision and a fallback when unusable', async () => {
    await openRegistration();
    await seedUser(server().app, 'carl', null);
    await seedUser(server().app, 'carl-2', null);
    const long = 'a'.repeat(64);
    const hundred = 'b'.repeat(100);
    for (const taken of [
      'b'.repeat(64),
      ...Array.from({ length: 11 }, (_, index) => `${'b'.repeat(63 - String(index + 2).length)}-${index + 2}`),
    ]) {
      await seedUser(server().app, taken, null);
    }
    const names: Record<string, unknown>[] = [];
    for (const [subject, claims] of [
      ['subject-carl-a', { preferred_username: 'carl' }],
      ['subject-carl-b', { preferred_username: 'Carl' }],
      ['subject-fallback-a', { name: 7 }],
      ['subject-fallback-b', { preferred_username: '!!', name: '   ' }],
      ['subject-long-a', { preferred_username: long }],
      ['subject-long-b', { preferred_username: long }],
      ['subject-hundred', { preferred_username: hundred }],
    ] as const) {
      const user = await signedInUser(server(), await signInAs(server(), provider, subject, claims));
      names.push({ username: user.username, displayName: user.displayName });
    }
    expect(names).toEqual([
      { username: 'carl-3', displayName: 'carl-3' },
      { username: 'carl-4', displayName: 'carl-4' },
      { username: 'user', displayName: 'user' },
      { username: 'user-2', displayName: 'user-2' },
      { username: long, displayName: long },
      { username: `${'a'.repeat(62)}-2`, displayName: `${'a'.repeat(62)}-2` },
      { username: `${'b'.repeat(61)}-13`, displayName: `${'b'.repeat(61)}-13` },
    ]);
  });

  test('two first sign-ins of one identity at once end as the same single user', async () => {
    await openRegistration();
    const before = await oidcRowCounts(server());
    const flows = [await startSignIn(server()), await startSignIn(server())];
    const callbacks = await Promise.all(
      flows.map((flow) => provider.approve(flow.authorizationUrl, 'subject-twice', { preferred_username: 'twice' })),
    );
    const responses = await Promise.all(
      flows.map((flow, index) => navigate(server(), callbackPath(callbacks[index] ?? new URL(publicUrl)), flow.oidcCookie)),
    );
    const users = await Promise.all(responses.map((response) => signedInUser(server(), response)));
    expect(users[0]?.id).toBe(users[1]?.id ?? '');
    expect(await oidcRowCounts(server())).toEqual({
      users: before.users + 1,
      sessions: before.sessions + 2,
      identities: before.identities + 1,
    });
  });

  test('an ID token with a wrong nonce, issuer or audience, an expired one or a wrong client secret is refused after one token request and signs nobody in', async () => {
    await openRegistration();
    const before = await oidcRowCounts(server());
    const refused = async (from: FakeOidcProvider, tokensBefore: number) => {
      const response = await signInAs(server(), from, 'subject-mallory', { preferred_username: 'mallory' });
      expect(response.headers.get('location')).toBe('/?error=oidcRejected');
      expect(cookieNamed(response, 'fylgja_session')).toBeUndefined();
      expect(from.tokenRequests()).toBe(tokensBefore + 1);
    };
    for (const options of [
      { nonceOverride: 'another-nonce' },
      { issuerOverride: 'https://evil.example.test' },
      { audienceOverride: 'another-client' },
      { expiresInSeconds: -600 },
    ]) {
      await withProvider(options, async (other) => {
        await saveOidc(server(), other);
        await refused(other, 0);
      });
    }
    await saveOidc(server(), provider);
    await storeOidc(server(), { clientSecretCiphertext: await sealText(server().app.sessionKey, 'oidc-client-secret', 'wrong') });
    await refused(provider, provider.tokenRequests());
    expect(await oidcRowCounts(server())).toEqual(before);
  });

  test('a replayed state is refused without another token request and the used flow is gone', async () => {
    await openRegistration();
    const started = await startSignIn(server());
    const callback = callbackPath(await provider.approve(started.authorizationUrl, 'subject-replay', { preferred_username: 'replay' }));
    const tokens = provider.tokenRequests();
    expect((await navigate(server(), callback, started.oidcCookie)).headers.get('location')).toBe('/');
    const nonce = started.authorizationUrl.searchParams.get('nonce') ?? '';
    expect(await server().sql`select count(*)::int as n from oidc_flows where nonce = ${nonce}`).toEqual([{ n: 0 }]);
    const replay = await navigate(server(), callback, started.oidcCookie);
    expect(replay.headers.get('location')).toBe('/?error=oidcFlowInvalid');
    expect(cookieNamed(replay, 'fylgja_session')).toBeUndefined();
    expect(provider.tokenRequests()).toBe(tokens + 1);
  });

  test('a missing or wrong browser binding cookie, a missing or unknown state is refused before any token request and leaves the flow usable', async () => {
    await openRegistration();
    const started = await startSignIn(server());
    const other = await startSignIn(server());
    const approved = await provider.approve(started.authorizationUrl, 'subject-binding', { preferred_username: 'binding' });
    const callback = callbackPath(approved);
    const unknownState = new URL(approved);
    unknownState.searchParams.set('state', newSessionToken().token);
    const tokens = provider.tokenRequests();
    for (const [path, cookie] of [
      [callback, undefined],
      [callback, other.oidcCookie],
      [callback, 'fylgja_oidc=short'],
      [callbackPath(unknownState), started.oidcCookie],
      ['/api/auth/oidc/callback?code=x', started.oidcCookie],
    ] as const) {
      const response = await navigate(server(), path, cookie);
      expect(response.headers.get('location')).toBe('/?error=oidcFlowInvalid');
      expect(cookieNamed(response, 'fylgja_session')).toBeUndefined();
      expect(cookieParts(cookieNamed(response, 'fylgja_oidc'))).toEqual(clearedOidcCookie);
    }
    expect(provider.tokenRequests()).toBe(tokens);
    expect((await navigate(server(), callback, started.oidcCookie)).headers.get('location')).toBe('/');
  });

  test('a secret sealed under another key or in an unknown format hides OIDC until an admin enters the secret again', async () => {
    const foreign = await sealText(await newKey(), 'oidc-client-secret', provider.clientSecret);
    const unknownFormat = Uint8Array.of(2, ...(server().app.config.current().oidc?.clientSecretCiphertext ?? new Uint8Array()).slice(1));
    const body = { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Company' };
    for (const clientSecretCiphertext of [foreign, unknownFormat]) {
      await storeOidc(server(), { clientSecretCiphertext });
      expect(await options()).toEqual({ registration: false, oidc: null });
      const refused = await navigate(server(), '/api/auth/oidc/start');
      expect(refused.status).toBe(302);
      expect(refused.headers.get('location')).toBe('/?error=oidcNotConfigured');
      expect(await settings()).toMatchObject({ oidc: { clientSecretSet: false } });
      const withoutSecret = await server().send('PUT', '/api/admin/settings', { oidc: body }, admin);
      expect(withoutSecret.status).toBe(400);
      expect(await withoutSecret.json()).toEqual({ error: 'invalidRequest' });
      expect(await options()).toEqual({ registration: false, oidc: null });
    }
    expect(
      (await server().send('PUT', '/api/admin/settings', { oidc: { ...body, clientSecret: provider.clientSecret } }, admin)).status,
    ).toBe(204);
    expect(await settings()).toMatchObject({ oidc: { clientSecretSet: true } });
    expect(await options()).toEqual({ registration: false, oidc: { label: 'Company' } });
    expect((await navigate(server(), '/api/auth/oidc/start')).headers.get('location')).toStartWith(`${provider.issuer.origin}/authorize`);
  });

  test('an admin saves trimmed provider settings with the secret as typed, sealed for its own purpose, and malformed ones are refused', async () => {
    const put = (oidc: unknown) => server().send('PUT', '/api/admin/settings', { oidc }, admin);
    const padded = `  ${provider.clientSecret}  `;
    const saved = await put({
      issuer: ` ${provider.issuer.origin} `,
      clientId: ` ${provider.clientId} `,
      clientSecret: padded,
      label: ' Team ',
    });
    expect(saved.status).toBe(204);
    expect(await settings()).toMatchObject({
      oidc: { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Team', clientSecretSet: true },
    });
    const stored = server().app.config.current().oidc;
    if (stored === null) throw new Error('not stored');
    expect(await openClientSecret(server().app.sessionKey, stored)).toBe(padded);
    expect((await openText(server().app.sessionKey, 'another-purpose', stored.clientSecretCiphertext)).kind).toBe('undecryptable');
    const valid = { issuer: provider.issuer.href, clientId: provider.clientId, clientSecret: provider.clientSecret, label: 'Company' };
    const answers: string[] = [];
    for (const oidc of [
      'x',
      [],
      { ...valid, extra: 1 },
      { ...valid, issuer: 'not a url' },
      { ...valid, issuer: 'ftp://id.example.test' },
      { ...valid, issuer: 'https://user:pw@id.example.test' },
      { ...valid, issuer: 'https://id.example.test/?a=1' },
      { ...valid, issuer: 'https://id.example.test/#x' },
      { ...valid, issuer: 'http://id.example.test' },
      { ...valid, issuer: 'http://10.0.0.1' },
      { ...valid, issuer: 'https://id.example.test/\ud800' },
      { ...valid, clientId: '' },
      { ...valid, clientId: 'x'.repeat(256) },
      { ...valid, clientId: 'app\udc00' },
      { ...valid, label: '  ' },
      { ...valid, label: 'x'.repeat(101) },
      { ...valid, label: 'x\ud800y' },
      { ...valid, clientSecret: '' },
      { ...valid, clientSecret: 7 },
      { ...valid, clientSecret: 'x'.repeat(1025) },
      { ...valid, clientSecret: 'x\ud800' },
    ]) {
      const response = await put(oidc);
      answers.push(`${JSON.stringify(oidc)} ${response.status} ${await response.text()}`);
    }
    expect(answers.filter((answer) => !answer.endsWith(' 400 {"error":"invalidRequest"}'))).toEqual([]);
    expect(server().app.config.current().oidc).toEqual(stored);
    await withProvider({ hostname: 'localhost' }, async (loopback) => {
      expect(loopback.issuer.hostname).toBe('localhost');
      const answer = await put({ ...valid, issuer: loopback.issuer.href, clientSecret: loopback.clientSecret });
      expect(`${answer.status} ${await answer.text()}`).toBe('204 ');
      expect(server().app.config.current().oidc?.issuer).toBe(loopback.issuer.href);
    });
  });

  test('start and link answer oidcNotConfigured when OIDC is off', async () => {
    expect(await server().app.config.update((current) => ({ ...current, oidc: null }))).toBe('saved');
    const before = await oidcRowCounts(server());
    const refused = await navigate(server(), '/api/auth/oidc/start');
    expect(refused.status).toBe(302);
    expect(refused.headers.get('location')).toBe('/?error=oidcNotConfigured');
    expect(cookieParts(cookieNamed(refused, 'fylgja_oidc'))).toEqual(clearedOidcCookie);
    const link = await server().post('/api/auth/oidc/link', {}, admin);
    expect(link.status).toBe(400);
    expect(await link.json()).toEqual({ error: 'oidcNotConfigured' });
    expect(await oidcRowCounts(server())).toEqual(before);
  });

  test('discovery is cached per issuer for ten minutes, and start answers oidcDiscoveryFailed once the provider is unreachable', async () => {
    await withProvider({}, async (short) => {
      await saveOidc(server(), short);
      expect((await navigate(server(), '/api/auth/oidc/start')).headers.get('location')).toStartWith(`${short.issuer.origin}/authorize`);
      short.stop();
      discoveryNow += 599_999;
      expect((await navigate(server(), '/api/auth/oidc/start')).headers.get('location')).toStartWith(`${short.issuer.origin}/authorize`);
      discoveryNow += 1;
      const failed = await navigate(server(), '/api/auth/oidc/start');
      expect(failed.headers.get('location')).toBe('/?error=oidcDiscoveryFailed');
      expect(cookieParts(cookieNamed(failed, 'fylgja_oidc'))).toEqual(clearedOidcCookie);
    });
    await storeOidc(server(), { issuer: 'http://127.0.0.1:1/' });
    expect((await navigate(server(), '/api/auth/oidc/start')).headers.get('location')).toBe('/?error=oidcDiscoveryFailed');
  });

  test('a failed discovery is shared by concurrent starts and remembered for 30 seconds, and a settings check still asks anew', async () => {
    let requests = 0;
    const answer = Promise.withResolvers<void>();
    const broken = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async () => {
        requests += 1;
        await answer.promise;
        if (requests === 1) discoveryNow += 5_000;
        return new Response('unavailable', { status: 503 });
      },
    });
    const issuer = `http://127.0.0.1:${broken.port}/`;
    const start = async () => (await navigate(server(), '/api/auth/oidc/start')).headers.get('location');
    try {
      await storeOidc(server(), { issuer });
      const together = [start(), start(), start()];
      for (let attempt = 0; attempt < 200 && requests === 0; attempt += 1) await Bun.sleep(5);
      await Bun.sleep(50);
      answer.resolve();
      expect(await Promise.all(together)).toEqual(Array(3).fill('/?error=oidcDiscoveryFailed'));
      expect(requests).toBe(1);
      discoveryNow += 29_999;
      expect(await start()).toBe('/?error=oidcDiscoveryFailed');
      expect(requests).toBe(1);
      expect(await server().app.oidc.discover(new URL(issuer))).toBe('oidcDiscoveryFailed');
      expect(requests).toBe(2);
      discoveryNow += 30_000;
      expect(await start()).toBe('/?error=oidcDiscoveryFailed');
      expect(requests).toBe(3);
    } finally {
      answer.resolve();
      broken.stop(true);
    }
  });
});

describe.skipIf(!databaseAvailable)('OIDC outside a configured public URL and test client', () => {
  test('without a public URL start answers oidcNotConfigured even with stored settings, enabling is refused before discovery and clearing still works', async () => {
    const discovered: string[] = [];
    class CountingClient extends OidcClient {
      override discover(issuer: URL): Promise<OidcProvider | 'oidcDiscoveryFailed'> {
        discovered.push(issuer.href);
        return super.discover(issuer);
      }
    }
    await withProvider({}, async (provider) => {
      await withServer(
        async (server) => {
          const clientSecretCiphertext = await sealText(server.app.sessionKey, 'oidc-client-secret', provider.clientSecret);
          const oidc = { issuer: provider.issuer.href, clientId: provider.clientId, clientSecretCiphertext, label: 'L' };
          expect(await server.app.config.update((current) => ({ ...current, oidc }))).toBe('saved');
          expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
          expect((await navigate(server, '/api/auth/oidc/start')).headers.get('location')).toBe('/?error=oidcNotConfigured');
          await seedUser(server.app, 'root', password, true);
          const cookie = await signIn(server, 'root', password);
          const body = { issuer: provider.issuer.href, clientId: provider.clientId, label: 'L' };
          for (const update of [{ ...body, clientSecret: provider.clientSecret }, body]) {
            const response = await server.send('PUT', '/api/admin/settings', { oidc: update }, cookie);
            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({ error: 'publicUrlMissing' });
          }
          expect((await server.send('PUT', '/api/admin/settings', { oidc: null }, cookie)).status).toBe(204);
          expect(server.app.config.current().oidc).toBeNull();
          expect(discovered).toEqual([]);
        },
        { oidcClient: new CountingClient({ allowInsecureRequests: true }) },
      );
    });
  });

  test('an open registration creates no user through OIDC until the first admin exists', async () => {
    await withProvider({}, async (provider) => {
      await withServer(
        async (server) => {
          await saveOidc(server, provider);
          expect(await server.app.config.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
          const refused = await signInAs(server, provider, 'subject-early', { preferred_username: 'early' });
          expect(refused.headers.get('location')).toBe('/?error=registrationClosed');
          expect(await oidcRowCounts(server)).toEqual({ users: 0, sessions: 0, identities: 0 });
          expect(await (await server.get('/api/setup')).json()).toEqual({ needed: true });
        },
        { settings: { publicUrl }, oidcClient: new OidcClient({ allowInsecureRequests: true }) },
      );
    });
  });

  test('the production OIDC client refuses a provider on plain HTTP', async () => {
    await withProvider({}, async (provider) => {
      await withServer(
        async (server) => {
          const clientSecretCiphertext = await sealText(server.app.sessionKey, 'oidc-client-secret', provider.clientSecret);
          const oidc = { issuer: provider.issuer.href, clientId: provider.clientId, clientSecretCiphertext, label: 'L' };
          expect(await server.app.config.update((current) => ({ ...current, oidc }))).toBe('saved');
          expect((await navigate(server, '/api/auth/oidc/start')).headers.get('location')).toBe('/?error=oidcDiscoveryFailed');
        },
        { settings: { publicUrl } },
      );
    });
  });
});

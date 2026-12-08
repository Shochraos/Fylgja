import { describe, expect, test } from 'bun:test';
import type { OidcSettings, UserRecord } from '../../src/auth/auth-store';
import { OidcClient } from '../../src/auth/oidc-client';
import { applyOidcPlan, type OidcUpdate, prepareOidc } from '../../src/auth/oidc-settings';
import { hashPassword } from '../../src/auth/password-hashing';
import { newSessionToken } from '../../src/auth/session-token';
import { sealText } from '../../src/crypto/sealed-text';
import { createOidcRoutes } from '../../src/http/oidc-routes';
import { routeKeys, servedRoutes, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { cookieParts } from '../fixtures/cookie-parts';
import { type FakeOidcOptions, type FakeOidcProvider, startFakeOidcProvider } from '../fixtures/fake-oidc-provider';
import { newKey } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const publicUrl = new URL('https://finance.example.test');
const password = 'a long enough passphrase';
const clearedOidcCookie = ['ft_oidc=', 'HttpOnly', 'Max-Age=0', 'Path=/api/auth/oidc', 'SameSite=Lax', 'Secure'];

interface OidcRun {
  readonly server: ApiServer;
  readonly provider: FakeOidcProvider;
}

async function saveOidc(server: ApiServer, update: OidcUpdate): Promise<void> {
  const { sessionKey } = server.app;
  const plan = await prepareOidc({ sessionKey, publicUrl, discover: (issuer) => server.app.oidc.discover(issuer) }, update);
  if (typeof plan === 'string') throw new Error(plan);
  const saved = await server.app.config.update(async (current) => {
    const oidc = await applyOidcPlan(sessionKey, current.oidc, plan);
    return oidc === 'invalidRequest' ? oidc : { ...current, oidc };
  });
  expect(saved).toBe('saved');
}

async function storeOidc(server: ApiServer, change: Partial<OidcSettings>): Promise<void> {
  const saved = await server.app.config.update((current) => {
    if (current.oidc === null) return 'oidcMissing';
    return { ...current, oidc: { ...current.oidc, ...change } };
  });
  expect(saved).toBe('saved');
}

async function withOidc(run: (ctx: OidcRun) => Promise<void>, providerOptions: FakeOidcOptions = {}): Promise<void> {
  const provider = await startFakeOidcProvider(providerOptions);
  try {
    await withServer(
      async (server) => {
        const update = { issuer: provider.issuer, clientId: provider.clientId, clientSecret: provider.clientSecret, label: 'Company' };
        await saveOidc(server, update);
        await run({ server, provider });
      },
      { settings: { publicUrl }, oidcClient: new OidcClient({ allowInsecureRequests: true }) },
    );
  } finally {
    provider.stop();
  }
}

function navigate(server: ApiServer, path: string, cookie?: string): Promise<Response> {
  return fetch(`${server.base}${path}`, { redirect: 'manual', headers: cookie === undefined ? {} : { cookie } });
}

function cookieNamed(response: Response, name: string): string | undefined {
  return response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`));
}

function pair(cookie: string | undefined): string {
  return (cookie ?? '').split(';')[0] ?? '';
}

interface Started {
  readonly authorizationUrl: URL;
  readonly oidcCookie: string;
}

async function startSignIn(server: ApiServer): Promise<Started> {
  const response = await navigate(server, '/api/auth/oidc/start');
  expect(response.status).toBe(302);
  return { authorizationUrl: new URL(response.headers.get('location') ?? ''), oidcCookie: pair(cookieNamed(response, 'ft_oidc')) };
}

function callbackPath(url: URL): string {
  return `${url.pathname}${url.search}`;
}

async function signInAs(ctx: OidcRun, subject: string, claims: Record<string, unknown> = {}): Promise<Response> {
  const started = await startSignIn(ctx.server);
  const callback = await ctx.provider.approve(started.authorizationUrl, subject, claims);
  return navigate(ctx.server, callbackPath(callback), started.oidcCookie);
}

async function localUser(
  server: ApiServer,
  username: string,
  withPassword = true,
  isAdmin = false,
): Promise<{ user: UserRecord; cookie: string }> {
  const passwordHash = withPassword ? await hashPassword(password) : null;
  const user = await server.app.users.create({ username, displayName: username, passwordHash, isAdmin }, apiServerStart);
  if (user === 'usernameTaken') throw new Error('taken');
  const cookie = withPassword ? sessionCookieOf(await server.post('/api/auth/login', { username, password })) : '';
  return { user, cookie };
}

async function rowCount(server: ApiServer, table: 'users' | 'sessions' | 'user_identities'): Promise<number> {
  const queries = {
    users: () => server.sql`select count(*)::int as n from users`,
    sessions: () => server.sql`select count(*)::int as n from sessions`,
    user_identities: () => server.sql`select count(*)::int as n from user_identities`,
  };
  const [row]: { n: number }[] = await queries[table]();
  return row?.n ?? -1;
}

async function openRegistration(server: ApiServer): Promise<void> {
  expect(await server.app.config.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
}

test('serves the OIDC routes', async () => {
  expect(await withOfflineContext((context) => routeKeys(createOidcRoutes(context)))).toEqual([
    'GET /start',
    'GET /callback',
    'POST /link',
    'DELETE /link',
  ]);
  expect((await servedRoutes()).filter((route) => route.includes(' /api/auth/oidc/'))).toEqual([
    'GET /api/auth/oidc/start',
    'GET /api/auth/oidc/callback',
    'POST /api/auth/oidc/link',
    'DELETE /api/auth/oidc/link',
  ]);
});

describe.skipIf(!databaseAvailable)('OIDC routes', () => {
  test('start redirects to the provider with PKCE and sets the browser binding cookie', async () => {
    await withOidc(async ({ server, provider }) => {
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: { label: 'Company' } });
      const response = await navigate(server, '/api/auth/oidc/start');
      expect(response.status).toBe(302);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toBe('');
      const location = new URL(response.headers.get('location') ?? '');
      expect(`${location.origin}${location.pathname}`).toBe(`${provider.issuer.origin}/authorize`);
      expect(location.searchParams.get('client_id')).toBe(provider.clientId);
      expect(location.searchParams.get('redirect_uri')).toBe('https://finance.example.test/api/auth/oidc/callback');
      expect(location.searchParams.get('scope')).toBe('openid profile');
      expect(location.searchParams.get('response_type')).toBe('code');
      expect(location.searchParams.get('code_challenge_method')).toBe('S256');
      expect(location.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(location.searchParams.get('nonce')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(response.headers.getSetCookie()).toHaveLength(1);
      const [bindingPair, ...bindingAttributes] = cookieParts(cookieNamed(response, 'ft_oidc'));
      expect(bindingPair).toMatch(/^ft_oidc=[A-Za-z0-9_-]{43}$/);
      expect(bindingAttributes).toEqual(['HttpOnly', 'Max-Age=600', 'Path=/api/auth/oidc', 'SameSite=Lax', 'Secure']);
      const [flow]: { state_hash: Uint8Array; nonce: string }[] = await server.sql`select state_hash, nonce from oidc_flows`;
      expect(flow?.nonce).toBe(location.searchParams.get('nonce') ?? '');
      expect(Buffer.from(flow?.state_hash ?? []).toString('base64url')).not.toBe(location.searchParams.get('state'));
    });
  });

  test('a full sign-in with registration open creates a user and a session, and signs the same user in again', async () => {
    await withOidc(async (ctx) => {
      const { server } = ctx;
      await openRegistration(server);
      const first = await signInAs(ctx, 'subject-1', { preferred_username: 'Alice.Smith', name: 'Alice Smith' });
      expect(first.status).toBe(302);
      expect(first.headers.get('location')).toBe('/');
      expect(first.headers.get('cache-control')).toBe('no-store');
      expect(cookieParts(cookieNamed(first, 'ft_oidc'))).toEqual(clearedOidcCookie);
      const [sessionPair, ...sessionAttributes] = cookieParts(cookieNamed(first, 'ft_session'));
      expect(sessionPair).toMatch(/^ft_session=[A-Za-z0-9_-]{43}$/);
      expect(sessionAttributes).toEqual(['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Lax', 'Secure']);
      const me = await server.get('/api/auth/me', pair(cookieNamed(first, 'ft_session')));
      const { user } = (await me.json()) as { user: { id: string; username: string; displayName: string } };
      expect(user).toMatchObject({ username: 'alice.smith', displayName: 'Alice Smith' });
      const [row]: { password_hash: string | null }[] = await server.sql`select password_hash from users where id = ${user.id}`;
      expect(row?.password_hash).toBeNull();
      const second = await signInAs(ctx, 'subject-1', { preferred_username: 'someone-else' });
      expect(second.headers.get('location')).toBe('/');
      const again = await server.get('/api/auth/me', pair(cookieNamed(second, 'ft_session')));
      expect(((await again.json()) as { user: { id: string } }).user.id).toBe(user.id);
      expect(await rowCount(server, 'users')).toBe(1);
      expect(await rowCount(server, 'sessions')).toBe(2);
      expect(await rowCount(server, 'user_identities')).toBe(1);
    });
  });

  test('registration closed refuses an unknown identity', async () => {
    await withOidc(async (ctx) => {
      const response = await signInAs(ctx, 'subject-1');
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/?error=registrationClosed');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(cookieNamed(response, 'ft_session')).toBeUndefined();
      expect(cookieParts(cookieNamed(response, 'ft_oidc'))).toEqual(clearedOidcCookie);
      expect(await rowCount(ctx.server, 'users')).toBe(0);
    });
  });

  test('a disabled user is refused', async () => {
    await withOidc(async (ctx) => {
      await openRegistration(ctx.server);
      await signInAs(ctx, 'subject-1', { preferred_username: 'bob' });
      await ctx.server.sql`update users set disabled_at = now()`;
      const response = await signInAs(ctx, 'subject-1');
      expect(response.headers.get('location')).toBe('/?error=accountDisabled');
      expect(cookieNamed(response, 'ft_session')).toBeUndefined();
      expect(await rowCount(ctx.server, 'sessions')).toBe(1);
    });
  });

  test('a username collision gets a numeric suffix', async () => {
    await withOidc(async (ctx) => {
      await openRegistration(ctx.server);
      await localUser(ctx.server, 'alice', false);
      await localUser(ctx.server, 'alice-2', false);
      const response = await signInAs(ctx, 'subject-1', { preferred_username: 'alice' });
      const me = await ctx.server.get('/api/auth/me', pair(cookieNamed(response, 'ft_session')));
      expect(((await me.json()) as { user: { username: string; displayName: string } }).user).toMatchObject({
        username: 'alice-3',
        displayName: 'alice-3',
      });
    });
  });

  for (const [name, options] of [
    ['wrong nonce', { nonceOverride: 'another-nonce' }],
    ['wrong issuer', { issuerOverride: 'https://evil.example.test' }],
    ['wrong audience', { audienceOverride: 'another-client' }],
    ['expired token', { expiresInSeconds: -600 }],
  ] as const) {
    test(`an ID token with a ${name} is rejected`, async () => {
      await withOidc(async (ctx) => {
        await openRegistration(ctx.server);
        const response = await signInAs(ctx, 'subject-1', { preferred_username: 'mallory' });
        expect(response.headers.get('location')).toBe('/?error=oidcRejected');
        expect(cookieNamed(response, 'ft_session')).toBeUndefined();
        expect(await rowCount(ctx.server, 'users')).toBe(0);
        expect(ctx.provider.tokenRequests()).toBe(1);
      }, options);
    });
  }

  test('a replayed state is refused', async () => {
    await withOidc(async (ctx) => {
      await openRegistration(ctx.server);
      const started = await startSignIn(ctx.server);
      const callback = callbackPath(await ctx.provider.approve(started.authorizationUrl, 'subject-1'));
      expect((await navigate(ctx.server, callback, started.oidcCookie)).headers.get('location')).toBe('/');
      const replay = await navigate(ctx.server, callback, started.oidcCookie);
      expect(replay.headers.get('location')).toBe('/?error=oidcFlowInvalid');
      expect(cookieNamed(replay, 'ft_session')).toBeUndefined();
      expect(ctx.provider.tokenRequests()).toBe(1);
    });
  });

  test('a missing or wrong browser binding cookie is refused and leaves the flow usable', async () => {
    await withOidc(async (ctx) => {
      await openRegistration(ctx.server);
      const started = await startSignIn(ctx.server);
      const other = await startSignIn(ctx.server);
      const callback = callbackPath(await ctx.provider.approve(started.authorizationUrl, 'subject-1'));
      for (const cookie of [undefined, other.oidcCookie, 'ft_oidc=short']) {
        const response = await navigate(ctx.server, callback, cookie);
        expect(response.headers.get('location')).toBe('/?error=oidcFlowInvalid');
        expect(cookieNamed(response, 'ft_session')).toBeUndefined();
        expect(cookieParts(cookieNamed(response, 'ft_oidc'))).toEqual(clearedOidcCookie);
      }
      expect(ctx.provider.tokenRequests()).toBe(0);
      expect((await navigate(ctx.server, callback, started.oidcCookie)).headers.get('location')).toBe('/');
    });
  });

  test('the callback guard refuses a link flow without a user before any exchange', async () => {
    await withOidc(async (ctx) => {
      const { cookie } = await localUser(ctx.server, 'judy');
      const state = newSessionToken();
      const binding = newSessionToken();
      await ctx.server.sql`
        insert into oidc_flows (state_hash, browser_binding_hash, nonce, code_verifier, purpose, user_id, expires_at)
        values (${state.hash}, ${binding.hash}, 'n', 'v', 'link', null, ${new Date('2026-12-04T10:05:00.000Z')})`;
      const response = await navigate(
        ctx.server,
        `/api/auth/oidc/callback?code=x&state=${state.token}`,
        `ft_oidc=${binding.token}; ${cookie}`,
      );
      expect(response.headers.get('location')).toBe('/?error=oidcFlowInvalid');
      expect(await rowCount(ctx.server, 'user_identities')).toBe(0);
      expect(ctx.provider.tokenRequests()).toBe(0);
    });
  });

  test('a callback without a state is refused', async () => {
    await withOidc(async (ctx) => {
      const started = await startSignIn(ctx.server);
      const response = await navigate(ctx.server, '/api/auth/oidc/callback?code=x', started.oidcCookie);
      expect(response.headers.get('location')).toBe('/?error=oidcFlowInvalid');
    });
  });

  test('a signed-in user links an identity, signs in with it, and unlinks it', async () => {
    await withOidc(async (ctx) => {
      const { server } = ctx;
      const { user, cookie } = await localUser(server, 'carol');
      const started = await server.post('/api/auth/oidc/link', {}, cookie);
      expect(started.status).toBe(200);
      const { url } = (await started.json()) as { url: string };
      const oidcCookie = pair(cookieNamed(started, 'ft_oidc'));
      expect(cookieParts(cookieNamed(started, 'ft_oidc')).slice(1)).toEqual([
        'HttpOnly',
        'Max-Age=600',
        'Path=/api/auth/oidc',
        'SameSite=Lax',
        'Secure',
      ]);
      const callback = await ctx.provider.approve(new URL(url), 'subject-carol');
      const linked = await navigate(server, callbackPath(callback), `${oidcCookie}; ${cookie}`);
      expect(linked.headers.get('location')).toBe('/');
      expect(cookieNamed(linked, 'ft_session')).toBeUndefined();
      expect(cookieParts(cookieNamed(linked, 'ft_oidc'))).toEqual(clearedOidcCookie);
      const identities: { user_id: string; subject: string }[] = await server.sql`select user_id, subject from user_identities`;
      expect(identities).toEqual([{ user_id: user.id, subject: 'subject-carol' }]);
      const signIn = await signInAs(ctx, 'subject-carol');
      const me = await server.get('/api/auth/me', pair(cookieNamed(signIn, 'ft_session')));
      expect(((await me.json()) as { user: { id: string } }).user.id).toBe(user.id);
      expect((await server.send('DELETE', '/api/auth/oidc/link', {}, cookie)).status).toBe(204);
      expect(await rowCount(server, 'user_identities')).toBe(0);
    });
  });

  test("a link flow completed with another user's session or none links nothing", async () => {
    await withOidc(async (ctx) => {
      const { server } = ctx;
      const carol = await localUser(server, 'carol');
      const dave = await localUser(server, 'dave');
      for (const session of [dave.cookie, undefined]) {
        const started = await server.post('/api/auth/oidc/link', {}, carol.cookie);
        const { url } = (await started.json()) as { url: string };
        const oidcCookie = pair(cookieNamed(started, 'ft_oidc'));
        const callback = await ctx.provider.approve(new URL(url), 'subject-x');
        const cookies = session === undefined ? oidcCookie : `${oidcCookie}; ${session}`;
        const response = await navigate(server, callbackPath(callback), cookies);
        expect(response.headers.get('location')).toBe('/?error=oidcFlowInvalid');
      }
      expect(await rowCount(server, 'user_identities')).toBe(0);
      expect(ctx.provider.tokenRequests()).toBe(0);
    });
  });

  test('linking an identity that belongs to another user is refused', async () => {
    await withOidc(async (ctx) => {
      const { server } = ctx;
      await openRegistration(server);
      await signInAs(ctx, 'subject-taken', { preferred_username: 'erin' });
      const frank = await localUser(server, 'frank');
      const started = await server.post('/api/auth/oidc/link', {}, frank.cookie);
      const { url } = (await started.json()) as { url: string };
      const callback = await ctx.provider.approve(new URL(url), 'subject-taken');
      const response = await navigate(server, callbackPath(callback), `${pair(cookieNamed(started, 'ft_oidc'))}; ${frank.cookie}`);
      expect(response.headers.get('location')).toBe('/?error=identityInUse');
      const owners: { username: string }[] = await server.sql`
        select u.username from user_identities i join users u on u.id = i.user_id`;
      expect(owners).toEqual([{ username: 'erin' }]);
    });
  });

  test('unlinking without a password is refused', async () => {
    await withOidc(async (ctx) => {
      await openRegistration(ctx.server);
      const signIn = await signInAs(ctx, 'subject-1', { preferred_username: 'gina' });
      const cookie = pair(cookieNamed(signIn, 'ft_session'));
      const response = await ctx.server.send('DELETE', '/api/auth/oidc/link', {}, cookie);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'lastSignInMethod' });
      expect(await rowCount(ctx.server, 'user_identities')).toBe(1);
    });
  });

  test('link routes need a session and a JSON content type', async () => {
    await withOidc(async ({ server }) => {
      const { cookie } = await localUser(server, 'hank');
      expect((await server.post('/api/auth/oidc/link', {})).status).toBe(401);
      expect((await server.send('DELETE', '/api/auth/oidc/link', {})).status).toBe(401);
      const plain = { origin: server.origin, 'content-type': 'text/plain', cookie };
      expect((await fetch(`${server.base}/api/auth/oidc/link`, { method: 'POST', headers: plain })).status).toBe(400);
      expect((await fetch(`${server.base}/api/auth/oidc/link`, { method: 'DELETE', headers: plain })).status).toBe(400);
    });
  });

  test('link writes without a body are accepted', async () => {
    await withOidc(async ({ server }) => {
      const { cookie } = await localUser(server, 'hank');
      const headers = { origin: server.origin, 'content-type': 'application/json', cookie };
      const link = await fetch(`${server.base}/api/auth/oidc/link`, { method: 'POST', headers });
      expect(link.status).toBe(200);
      expect(Object.keys(await link.json())).toEqual(['url']);
      const unlink = await fetch(`${server.base}/api/auth/oidc/link`, { method: 'DELETE', headers });
      expect(unlink.status).toBe(204);
    });
  });

  test('a secret sealed under another key hides OIDC until an admin enters the secret again', async () => {
    await withOidc(async ({ server, provider }) => {
      const foreign = await sealText(await newKey(), 'oidc-client-secret', provider.clientSecret);
      await storeOidc(server, { clientSecretCiphertext: foreign });
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
      const start = await navigate(server, '/api/auth/oidc/start');
      expect(start.status).toBe(302);
      expect(start.headers.get('location')).toBe('/?error=oidcNotConfigured');
      const admin = await localUser(server, 'root', true, true);
      const body = { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Company' };
      const withoutSecret = await server.send('PUT', '/api/admin/settings', { oidc: body }, admin.cookie);
      expect(withoutSecret.status).toBe(400);
      expect(await withoutSecret.json()).toEqual({ error: 'invalidRequest' });
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
      const oidc = { ...body, clientSecret: provider.clientSecret };
      expect((await server.send('PUT', '/api/admin/settings', { oidc }, admin.cookie)).status).toBe(204);
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: { label: 'Company' } });
      expect((await navigate(server, '/api/auth/oidc/start')).headers.get('location')).toStartWith(`${provider.issuer.origin}/authorize`);
    });
  });
});

describe.skipIf(!databaseAvailable)('OIDC routes without a configured provider', () => {
  test('start and link answer oidcNotConfigured when OIDC is off', async () => {
    await withServer(
      async (server) => {
        const start = await navigate(server, '/api/auth/oidc/start');
        expect(start.status).toBe(302);
        expect(start.headers.get('location')).toBe('/?error=oidcNotConfigured');
        const { cookie } = await localUser(server, 'ivan');
        const link = await server.post('/api/auth/oidc/link', {}, cookie);
        expect(link.status).toBe(400);
        expect(await link.json()).toEqual({ error: 'oidcNotConfigured' });
        expect(await rowCount(server, 'users')).toBe(1);
      },
      { settings: { publicUrl } },
    );
  });

  test('start answers oidcNotConfigured without a public URL even when settings exist', async () => {
    const provider = await startFakeOidcProvider();
    try {
      await withServer(
        async (server) => {
          const clientSecretCiphertext = await sealText(server.app.sessionKey, 'oidc-client-secret', provider.clientSecret);
          const oidc = { issuer: provider.issuer.href, clientId: provider.clientId, clientSecretCiphertext, label: 'L' };
          expect(await server.app.config.update((current) => ({ ...current, oidc }))).toBe('saved');
          expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
          const start = await navigate(server, '/api/auth/oidc/start');
          expect(start.headers.get('location')).toBe('/?error=oidcNotConfigured');
        },
        { oidcClient: new OidcClient({ allowInsecureRequests: true }) },
      );
    } finally {
      provider.stop();
    }
  });

  test('start answers oidcDiscoveryFailed when the provider is unreachable', async () => {
    const provider = await startFakeOidcProvider();
    try {
      await withServer(
        async (server) => {
          const update = { issuer: provider.issuer, clientId: provider.clientId, clientSecret: provider.clientSecret, label: 'L' };
          await saveOidc(server, update);
          await storeOidc(server, { issuer: 'http://127.0.0.1:1/' });
          const start = await navigate(server, '/api/auth/oidc/start');
          expect(start.headers.get('location')).toBe('/?error=oidcDiscoveryFailed');
          expect(cookieParts(cookieNamed(start, 'ft_oidc'))).toEqual(clearedOidcCookie);
        },
        { settings: { publicUrl }, oidcClient: new OidcClient({ allowInsecureRequests: true }) },
      );
    } finally {
      provider.stop();
    }
  });
});

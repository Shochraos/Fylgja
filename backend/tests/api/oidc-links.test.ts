import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { OidcClient } from '../../src/auth/oidc-client';
import { newSessionToken } from '../../src/auth/session-token';
import { defaultAppConfig } from '../../src/config/app-config';
import { linkStartResponse } from '../../src/http/oidc-schemas';
import { apiServerStart } from '../fixtures/api-server';
import { expectFailure, seedUser, signIn } from '../fixtures/auth-users';
import { cookieParts } from '../fixtures/cookie-parts';
import { type FakeOidcProvider, startFakeOidcProvider } from '../fixtures/fake-oidc-provider';
import {
  callbackPath,
  clearedOidcCookie,
  cookieNamed,
  navigate,
  oidcCookieAttributes,
  pair,
  publicUrl,
  saveOidc,
  signInAs,
  startLink,
} from '../fixtures/oidc-flow';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const password = 'a long enough passphrase';

describe.skipIf(!databaseAvailable)('OIDC links', () => {
  const server = sharedServer({ settings: { publicUrl }, oidcClient: new OidcClient({ allowInsecureRequests: true }) });
  let provider: FakeOidcProvider;

  beforeAll(async () => {
    provider = await startFakeOidcProvider();
    await seedUser(server().app, 'root', null, true);
  });

  afterAll(() => {
    provider.stop();
  });

  beforeEach(async () => {
    expect(await server().app.config.update(() => defaultAppConfig)).toBe('saved');
    await saveOidc(server(), provider);
  });

  async function localUser(username: string): Promise<{ id: string; cookie: string }> {
    const user = await seedUser(server().app, username, password);
    return { id: user.id, cookie: await signIn(server(), username, password) };
  }

  async function identities(userId: string): Promise<{ subject: string }[]> {
    return server().sql`select subject from user_identities where user_id = ${userId}`;
  }

  test('a signed-in user links an identity, signs in with it, links it again harmlessly and unlinks it', async () => {
    const carol = await localUser('carol');
    const started = await startLink(server(), carol.cookie, password);
    const body = await started.response.json();
    expect(linkStartResponse.parse(body)).toEqual(body);
    expect(Object.keys(body)).toEqual(['url']);
    expect(started.url.searchParams.get('redirect_uri')).toBe('https://finance.example.test/api/auth/oidc/callback');
    expect(cookieParts(cookieNamed(started.response, 'fylgja_oidc')).slice(1)).toEqual(oidcCookieAttributes);
    const nonce = started.url.searchParams.get('nonce') ?? '';
    expect(await server().sql`select purpose, user_id from oidc_flows where nonce = ${nonce}`).toEqual([
      { purpose: 'link', user_id: carol.id },
    ]);
    const callback = await provider.approve(started.url, 'subject-carol');
    const linked = await navigate(server(), callbackPath(callback), `${started.oidcCookie}; ${carol.cookie}`);
    expect(linked.headers.get('location')).toBe('/');
    expect(cookieNamed(linked, 'fylgja_session')).toBeUndefined();
    expect(cookieParts(cookieNamed(linked, 'fylgja_oidc'))).toEqual(clearedOidcCookie);
    expect(await server().sql`select user_id, issuer, subject from user_identities where subject = 'subject-carol'`).toEqual([
      { user_id: carol.id, issuer: provider.issuer.origin, subject: 'subject-carol' },
    ]);
    const signedIn = await signInAs(server(), provider, 'subject-carol');
    const me = await server().get('/api/auth/me', pair(cookieNamed(signedIn, 'fylgja_session')));
    expect(((await me.json()) as { user: { id: string } }).user.id).toBe(carol.id);
    const again = await startLink(server(), carol.cookie, password);
    const relinked = await navigate(
      server(),
      callbackPath(await provider.approve(again.url, 'subject-carol')),
      `${again.oidcCookie}; ${carol.cookie}`,
    );
    expect(relinked.headers.get('location')).toBe('/');
    expect(await identities(carol.id)).toEqual([{ subject: 'subject-carol' }]);
    const unlinked = await server().send('DELETE', '/api/auth/oidc/link', {}, carol.cookie);
    expect(unlinked.status).toBe(204);
    expect(await identities(carol.id)).toEqual([]);
    expect((await signInAs(server(), provider, 'subject-carol')).headers.get('location')).toBe('/?error=registrationClosed');
  });

  test("a link flow completed with another user's session or none links nothing", async () => {
    const dana = await localUser('dana');
    const eric = await localUser('eric');
    const tokens = provider.tokenRequests();
    for (const session of [eric.cookie, undefined]) {
      const started = await startLink(server(), dana.cookie, password);
      const callback = await provider.approve(started.url, 'subject-x');
      const cookies = session === undefined ? started.oidcCookie : `${started.oidcCookie}; ${session}`;
      const response = await navigate(server(), callbackPath(callback), cookies);
      expect(response.headers.get('location')).toBe('/?error=oidcFlowInvalid');
      expect(cookieNamed(response, 'fylgja_session')).toBeUndefined();
    }
    expect(await server().sql`select count(*)::int as n from user_identities where subject = 'subject-x'`).toEqual([{ n: 0 }]);
    expect(provider.tokenRequests()).toBe(tokens);
  });

  test('a link flow completed by a session that must change its password links nothing', async () => {
    const ivan = await localUser('ivan');
    const started = await startLink(server(), ivan.cookie, password);
    const callback = await provider.approve(started.url, 'subject-ivan');
    await server().sql`update users set must_change_password = true where id = ${ivan.id}`;
    const tokens = provider.tokenRequests();
    const response = await navigate(server(), callbackPath(callback), `${started.oidcCookie}; ${ivan.cookie}`);
    expect(response.headers.get('location')).toBe('/?error=oidcFlowInvalid');
    expect(await identities(ivan.id)).toEqual([]);
    expect(provider.tokenRequests()).toBe(tokens);
  });

  test('the callback guard refuses a link flow without a user before any exchange', async () => {
    const judy = await localUser('judy');
    const state = newSessionToken();
    const binding = newSessionToken();
    await server().sql`
      insert into oidc_flows (state_hash, browser_binding_hash, nonce, code_verifier, purpose, user_id, expires_at)
      values (${state.hash}, ${binding.hash}, 'n', 'v', 'link', null, ${new Date(apiServerStart.getTime() + 300_000)})`;
    const tokens = provider.tokenRequests();
    const response = await navigate(
      server(),
      `/api/auth/oidc/callback?code=x&state=${state.token}`,
      `fylgja_oidc=${binding.token}; ${judy.cookie}`,
    );
    expect(response.headers.get('location')).toBe('/?error=oidcFlowInvalid');
    expect(await identities(judy.id)).toEqual([]);
    expect(provider.tokenRequests()).toBe(tokens);
  });

  test('linking an identity that belongs to another user is refused', async () => {
    expect(await server().app.config.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
    await signInAs(server(), provider, 'subject-taken', { preferred_username: 'erin' });
    const frank = await localUser('frank');
    const started = await startLink(server(), frank.cookie, password);
    const callback = await provider.approve(started.url, 'subject-taken');
    const response = await navigate(server(), callbackPath(callback), `${started.oidcCookie}; ${frank.cookie}`);
    expect(response.headers.get('location')).toBe('/?error=identityInUse');
    expect(
      await server().sql`select u.username from user_identities i join users u on u.id = i.user_id where i.subject = 'subject-taken'`,
    ).toEqual([{ username: 'erin' }]);
    expect(await identities(frank.id)).toEqual([]);
  });

  test('unlinking the only sign-in method of a user without a password is refused', async () => {
    expect(await server().app.config.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
    const signedIn = await signInAs(server(), provider, 'subject-gina', { preferred_username: 'gina' });
    const cookie = pair(cookieNamed(signedIn, 'fylgja_session'));
    await expectFailure(await server().send('DELETE', '/api/auth/oidc/link', {}, cookie), 409, 'lastSignInMethod');
    expect(await server().sql`select count(*)::int as n from user_identities where subject = 'subject-gina'`).toEqual([{ n: 1 }]);
  });

  test('linking needs the current password of a user who has one and counts wrong ones against the sign-in throttle', async () => {
    const kate = await localUser('kate');
    const link = (body: unknown) => server().post('/api/auth/oidc/link', body, kate.cookie);
    const flows = async () => (await server().sql`select count(*)::int as n from oidc_flows where user_id = ${kate.id}`)[0]?.n;
    for (const body of [{}, { current: 'not the passphrase' }, { current: 12 }]) {
      const refused = await link(body);
      await expectFailure(refused, 400, 'currentPasswordRejected');
    }
    expect(await flows()).toBe(0);
    expect((await link({ current: password })).status).toBe(200);
    expect(await flows()).toBe(1);
    for (let attempt = 0; attempt < 5; attempt += 1)
      await expectFailure(await link({ current: 'not the passphrase' }), 400, 'currentPasswordRejected');
    await expectFailure(await link({ current: password }), 429, 'tooManyAttempts');
    expect(await flows()).toBe(1);
  });

  test('a user without a password links without one', async () => {
    expect(await server().app.config.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
    const signedIn = await signInAs(server(), provider, 'subject-lena', { preferred_username: 'lena' });
    const started = await startLink(server(), pair(cookieNamed(signedIn, 'fylgja_session')));
    expect(started.url.searchParams.get('client_id')).toBe(provider.clientId);
  });

  test('link routes need a session and a JSON content type, and only unlinking takes no body', async () => {
    const { cookie } = await localUser('hank');
    const { base, origin, post, send } = server();
    await expectFailure(await post('/api/auth/oidc/link', {}), 401, 'signInRequired');
    await expectFailure(await send('DELETE', '/api/auth/oidc/link', {}), 401, 'signInRequired');
    const plain = { origin, 'content-type': 'text/plain', cookie };
    await expectFailure(await fetch(`${base}/api/auth/oidc/link`, { method: 'POST', headers: plain }), 400, 'invalidRequest');
    await expectFailure(await fetch(`${base}/api/auth/oidc/link`, { method: 'DELETE', headers: plain }), 400, 'invalidRequest');
    const headers = { origin, 'content-type': 'application/json', cookie };
    await expectFailure(await fetch(`${base}/api/auth/oidc/link`, { method: 'POST', headers }), 400, 'invalidRequest');
    const link = await post('/api/auth/oidc/link', { current: password }, cookie);
    expect(link.status).toBe(200);
    expect(Object.keys(await link.json())).toEqual(['url']);
    expect((await fetch(`${base}/api/auth/oidc/link`, { method: 'DELETE', headers })).status).toBe(204);
  });
});

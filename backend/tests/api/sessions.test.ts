import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { verifyPassword } from '../../src/auth/password-hashing';
import { hashSessionToken, newSessionToken } from '../../src/auth/session-token';
import { parseTrustedProxies } from '../../src/http/trusted-proxy';
import { userJson } from '../../src/http/user-json';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { publicRoutes, servedRoutes } from '../fixtures/api-routes';
import { apiServerStart, sessionCookieOf, type WriteMethod } from '../fixtures/api-server';
import { expectFailure, expectNoSecrets, seedUser, signIn } from '../fixtures/auth-users';
import { cookieParts } from '../fixtures/cookie-parts';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const start = apiServerStart;
const day = 86_400_000;
const minute = 60_000;
const password = 'alice correct horse';
const otherPassword = 'bob battery staple';
const nextPassword = 'a brand new passphrase';
const clearedCookie = 'fylgja_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
const sampleId = '00000000-0000-4000-8000-000000000001';

let now = start;

function at(ms: number): Date {
  return new Date(start.getTime() + ms);
}

let verify: ReturnType<typeof spyOn<typeof Bun.password, 'verify'>> | undefined;
let lookup: { mockRestore(): void } | undefined;

afterEach(() => {
  verify?.mockRestore();
  verify = undefined;
  lookup?.mockRestore();
  lookup = undefined;
});

describe.skipIf(!databaseAvailable)('sessions', () => {
  const trustedProxies = parseTrustedProxies('127.0.0.1');
  if (trustedProxies === undefined) throw new Error('no trusted proxy');
  const server = sharedServer({ clock: () => now, settings: { trustedProxies } });
  const me = (cookie?: string) => server().get('/api/auth/me', cookie);
  const changePassword = (body: unknown, cookie?: string) => server().post('/api/auth/password', body, cookie);

  beforeEach(() => {
    now = start;
  });

  async function sessionCookie(userId: string): Promise<string> {
    const { token, hash } = newSessionToken();
    await server().app.sessions.create(userId, hash, now);
    return `fylgja_session=${token}`;
  }

  async function expiries(userId: string): Promise<Date[]> {
    const rows: { expires_at: Date }[] = await server().sql`
      select expires_at from sessions where user_id = ${userId} order by expires_at`;
    return rows.map((row) => row.expires_at);
  }

  async function expiryOf(cookie: string): Promise<Date | undefined> {
    const hash = hashSessionToken(cookie.slice('fylgja_session='.length));
    const [row]: { expires_at: Date }[] = await server().sql`select expires_at from sessions where token_hash = ${hash ?? null}`;
    return row?.expires_at;
  }

  async function storedHash(userId: string): Promise<string | null> {
    const [row]: { password_hash: string | null }[] = await server().sql`select password_hash from users where id = ${userId}`;
    return row?.password_hash ?? null;
  }

  test('a session lives 7 days after its last use and 30 days at most, and a sign-in removes only sessions already past their stored expiry', async () => {
    const { app } = server();
    const lena = await seedUser(app, 'lena', password);
    const kept = await signIn(server(), 'lena', password);
    const idle = await signIn(server(), 'lena', password);
    const expired = await signIn(server(), 'lena', password);
    const guarded = await signIn(server(), 'lena', password);
    expect(await expiries(lena.id)).toEqual([at(7 * day), at(7 * day), at(7 * day), at(7 * day)]);
    now = at(5 * day);
    expect((await me(kept)).status).toBe(200);
    expect(await expiryOf(kept)).toEqual(at(12 * day));
    now = at(7 * day);
    expect((await me(idle)).status).toBe(200);
    expect(await expiryOf(idle)).toEqual(at(14 * day));
    await signIn(server(), 'lena', password);
    expect(await expiries(lena.id)).toEqual([at(7 * day), at(7 * day), at(12 * day), at(14 * day), at(14 * day)]);
    now = at(7 * day + 1);
    expect(await expiryOf(guarded)).toEqual(at(7 * day));
    await expectFailure(await me(guarded), 401, 'signInRequired');
    expect(await expiryOf(guarded)).toBeUndefined();
    await signIn(server(), 'lena', password);
    expect(await expiries(lena.id)).toEqual([at(12 * day), at(14 * day), at(14 * day), at(14 * day + 1)]);
    expect(await expiryOf(expired)).toBeUndefined();
    await expectFailure(await me(expired), 401, 'signInRequired');
    for (const [ms, expiry] of [
      [11 * day, 18 * day],
      [17 * day, 24 * day],
      [23 * day, 30 * day],
      [27 * day, 30 * day],
      [30 * day, 30 * day],
    ] as const) {
      now = at(ms);
      expect(`${ms} ${(await me(kept)).status}`).toBe(`${ms} 200`);
      expect(await expiryOf(kept)).toEqual(at(expiry));
    }
    now = at(30 * day + 1);
    await expectFailure(await me(kept), 401, 'signInRequired');
    expect(await expiryOf(kept)).toBeUndefined();
  });

  test('a sign-in removes expired sessions and keeps live sessions of other users', async () => {
    const { app, sql, get, post } = server();
    const erinPassword = 'erin correct horse';
    const frankPassword = 'frank battery staple';
    const erin = await seedUser(app, 'erin', erinPassword);
    const frank = await seedUser(app, 'frank', frankPassword);
    const frankLogin = await post('/api/auth/login', { username: 'frank', password: frankPassword });
    expect(frankLogin.status).toBe(200);
    const expiredAt = new Date(start.getTime() - 1000);
    const createdAt = new Date(start.getTime() - 40 * day);
    const [expired] = await sql`
      insert into sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
      values (${newSessionToken().hash}, ${erin.id}, ${createdAt}, ${createdAt}, ${expiredAt})
      returning id`;
    expect((await post('/api/auth/login', { username: 'erin', password: erinPassword })).status).toBe(200);
    expect((await sql`select id from sessions where id = ${expired.id}`).length).toBe(0);
    expect((await sql`select id from sessions where user_id = ${frank.id}`).length).toBe(1);
    expect((await sql`select id from sessions where user_id = ${erin.id}`).length).toBe(1);
    expect(await (await get('/api/auth/me', sessionCookieOf(frankLogin))).json()).toEqual({
      user: userJson(frank),
      hasPhoto: false,
      preferences: defaultPreferences,
    });
  });

  test('logout removes its session only and clears the cookie', async () => {
    const { app, sql, post } = server();
    const mark = await seedUser(app, 'mark', password);
    const kept = await signIn(server(), 'mark', password);
    const cookie = await signIn(server(), 'mark', password);
    const out = await post('/api/auth/logout', {}, cookie);
    expect(out.status).toBe(204);
    expect(cookieParts(out.headers.get('set-cookie'))).toEqual(cookieParts(clearedCookie));
    expect(await out.text()).toBe('');
    await expectFailure(await me(cookie), 401, 'signInRequired');
    await expectFailure(await post('/api/auth/logout', {}, cookie), 401, 'signInRequired', clearedCookie);
    expect((await sql`select id from sessions where user_id = ${mark.id}`).length).toBe(1);
    expect((await me(kept)).status).toBe(200);
  });

  test('logout with an unknown, expired or missing cookie answers 401 and clears the cookie, me and password change only answer 401', async () => {
    const { app, post } = server();
    const nina = await seedUser(app, 'nina', password);
    const unknown = `fylgja_session=${newSessionToken().token}`;
    for (const token of [newSessionToken().token, '', 'a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}=`, `${'a'.repeat(42)}+`]) {
      await expectFailure(await post('/api/auth/logout', {}, `fylgja_session=${token}`), 401, 'signInRequired', clearedCookie);
    }
    now = at(-8 * day);
    const expired = await sessionCookie(nina.id);
    now = start;
    await expectFailure(await post('/api/auth/logout', {}, expired), 401, 'signInRequired', clearedCookie);
    await expectFailure(await post('/api/auth/logout', {}), 401, 'signInRequired', clearedCookie);
    await expectFailure(await me(unknown), 401, 'signInRequired');
    await expectFailure(await me(), 401, 'signInRequired');
    await expectFailure(await changePassword({ next: nextPassword }, unknown), 401, 'signInRequired');
    await expectFailure(await changePassword({ current: password, next: nextPassword }), 401, 'signInRequired');
  });

  test('a must-change session reaches exactly me, password change and logout', async () => {
    const { app, get, send } = server();
    const oscar = await seedUser(app, 'oscar', password);
    await app.users.setPassword(oscar.id, oscar.passwordHash ?? '', true, start);
    const reached: string[] = [];
    for (const route of await servedRoutes()) {
      if (publicRoutes.includes(route)) continue;
      const [method = '', template = ''] = route.split(' ');
      const path = template.replaceAll(/:[A-Za-z]+/g, sampleId);
      const cookie = await sessionCookie(oscar.id);
      const response = method === 'GET' ? await get(path, cookie) : await send(method as WriteMethod, path, {}, cookie);
      if ((await response.text()) !== '{"error":"passwordChangeRequired"}') reached.push(route);
    }
    expect(reached.sort()).toEqual(['GET /api/auth/me', 'POST /api/auth/logout', 'POST /api/auth/password']);
  });

  test('a forced change needs no current password, clears the flag and leaves a blocked sign-in blocked', async () => {
    const { app, post, texts } = server();
    const paul = await seedUser(app, 'paul', password);
    await app.users.setPassword(paul.id, paul.passwordHash ?? '', true, start);
    const login = await post('/api/auth/login', { username: 'paul', password });
    expect(login.status).toBe(200);
    expect(((await login.json()) as { user: { mustChangePassword: boolean } }).user.mustChangePassword).toBe(true);
    const cookie = cookieParts(login.headers.get('set-cookie'))[0] ?? '';
    expect(await (await me(cookie)).json()).toMatchObject({ user: { mustChangePassword: true } });
    for (let count = 0; count < 5; count += 1)
      await expectFailure(await post('/api/auth/login', { username: 'paul', password: otherPassword }), 401, 'credentialsRejected');
    await expectFailure(await changePassword({ next: 'short' }, cookie), 400, 'passwordInvalid');
    const changed = await changePassword({ next: nextPassword }, cookie);
    expect(changed.status).toBe(204);
    expect(await changed.text()).toBe('');
    expect(await (await me(cookie)).json()).toMatchObject({ user: { id: paul.id, mustChangePassword: false, hasPassword: true } });
    expect(await verifyPassword(nextPassword, await storedHash(paul.id))).toBe(true);
    await expectFailure(await post('/api/auth/login', { username: 'paul', password: nextPassword }), 429, 'tooManyAttempts');
    now = at(15 * minute);
    await expectFailure(await post('/api/auth/login', { username: 'paul', password }), 401, 'credentialsRejected');
    expect((await post('/api/auth/login', { username: 'paul', password: nextPassword })).status).toBe(200);
    expectNoSecrets(texts, password, nextPassword);
  });

  test('a user without a password sets one without a current password, even while sign-in is blocked, and the block stays', async () => {
    const { app, post } = server();
    const quinn = await seedUser(app, 'quinn', null);
    const cookie = await sessionCookie(quinn.id);
    for (let count = 0; count < 5; count += 1)
      await expectFailure(await post('/api/auth/login', { username: 'quinn', password }), 401, 'credentialsRejected');
    expect((await changePassword({ next: nextPassword }, cookie)).status).toBe(204);
    expect(await verifyPassword(nextPassword, await storedHash(quinn.id))).toBe(true);
    expect(await (await me(cookie)).json()).toMatchObject({ user: { hasPassword: true, passwordChangedAt: start.toISOString() } });
    await expectFailure(await post('/api/auth/login', { username: 'quinn', password: nextPassword }), 429, 'tooManyAttempts');
  });

  test('a password change needs the current password, ends the other sessions of the user only and stamps the change time', async () => {
    const { app, sql } = server();
    const rita = await seedUser(app, 'rita', password);
    await seedUser(app, 'sam', otherPassword);
    const other = await signIn(server(), 'rita', password);
    const cookie = await signIn(server(), 'rita', password);
    const sam = await signIn(server(), 'sam', otherPassword);
    for (const body of [{ next: nextPassword }, { current: otherPassword, next: nextPassword }, { current: 12, next: nextPassword }]) {
      await expectFailure(await changePassword(body, cookie), 400, 'currentPasswordRejected');
    }
    for (const next of ['short', 42])
      await expectFailure(await changePassword({ current: password, next }, cookie), 400, 'passwordInvalid');
    expect(await verifyPassword(password, await storedHash(rita.id))).toBe(true);
    expect((await sql`select id from sessions where user_id = ${rita.id}`).length).toBe(2);
    now = at(60 * minute);
    const changed = await changePassword({ current: password, next: nextPassword }, cookie);
    expect(changed.status).toBe(204);
    expect(await verifyPassword(nextPassword, await storedHash(rita.id))).toBe(true);
    expect(await sql`select updated_at, password_changed_at from users where id = ${rita.id}`).toEqual([
      { updated_at: now, password_changed_at: now },
    ]);
    expect(await (await me(cookie)).json()).toMatchObject({ user: { passwordChangedAt: now.toISOString() } });
    await expectFailure(await me(other), 401, 'signInRequired');
    expect((await me(sam)).status).toBe(200);
    await expectFailure(await server().post('/api/auth/login', { username: 'rita', password }), 401, 'credentialsRejected');
    expect((await server().post('/api/auth/login', { username: 'rita', password: nextPassword })).status).toBe(200);
  });

  function heldLookup(username: string): { readonly reached: Promise<void>; readonly release: () => void } {
    const { users } = server().app;
    const original = users.findByUsername.bind(users);
    let reach = (): void => undefined;
    let release = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      reach = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    lookup = spyOn(users, 'findByUsername').mockImplementation(async (name) => {
      const user = await original(name);
      if (name === username) {
        reach();
        await gate;
      }
      return user;
    });
    return { reached, release };
  }

  const superseded: readonly (readonly [string, string, number, (userId: string, own: string, admin: string) => Promise<Response>])[] = [
    ['changes the password', 'uma', 1, (_userId, own) => changePassword({ current: password, next: nextPassword }, own)],
    [
      'gets a password reset from an admin',
      'una',
      0,
      (id, _own, admin) => server().post(`/api/admin/users/${id}/password-reset`, {}, admin),
    ],
    ['is disabled by an admin', 'ursel', 0, (id, _own, admin) => server().post(`/api/admin/users/${id}/disable`, {}, admin)],
  ];

  test.each(superseded)(
    'a sign-in that read the user before the user %s gets no session',
    async (_event, username, sessionsLeft, supersede) => {
      const { app, post, sql } = server();
      const user = await seedUser(app, username, password);
      const admin = await seedUser(app, `${username}-admin`, null, true);
      const own = await sessionCookie(user.id);
      const held = heldLookup(username);
      const straddling = post('/api/auth/login', { username, password });
      await held.reached;
      const changed = await supersede(user.id, own, await sessionCookie(admin.id));
      held.release();
      const answer = await straddling;
      expect(changed.ok).toBe(true);
      await expectFailure(answer, 401, 'credentialsRejected');
      expect((await sql`select id from sessions where user_id = ${user.id}`).length).toBe(sessionsLeft);
    },
  );

  test('wrong current passwords count against the sign-in throttle of that address, a right one clears it', async () => {
    const { app } = server();
    const tina = await seedUser(app, 'tina', password);
    const cookie = await signIn(server(), 'tina', password);
    const wrong = { current: otherPassword, next: nextPassword };
    for (let count = 0; count < 4; count += 1) await expectFailure(await changePassword(wrong, cookie), 400, 'currentPasswordRejected');
    await expectFailure(await changePassword({ current: password, next: 'short' }, cookie), 400, 'passwordInvalid');
    for (let count = 0; count < 5; count += 1) await expectFailure(await changePassword(wrong, cookie), 400, 'currentPasswordRejected');
    verify = spyOn(Bun.password, 'verify');
    await expectFailure(await changePassword({ current: password, next: nextPassword }, cookie), 429, 'tooManyAttempts');
    expect(verify).toHaveBeenCalledTimes(0);
    verify.mockRestore();
    verify = undefined;
    await expectFailure(await server().post('/api/auth/login', { username: 'tina', password }), 429, 'tooManyAttempts');
    expect((await me(cookie)).status).toBe(200);
    expect(await verifyPassword(password, await storedHash(tina.id))).toBe(true);
    const elsewhere = await fetch(`${server().base}/api/auth/password`, {
      method: 'POST',
      body: JSON.stringify({ current: password, next: nextPassword }),
      headers: { origin: server().origin, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7', cookie },
    });
    expect(elsewhere.status).toBe(204);
    expect(await verifyPassword(nextPassword, await storedHash(tina.id))).toBe(true);
  });
});

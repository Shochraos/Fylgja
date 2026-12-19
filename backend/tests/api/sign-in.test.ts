import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { maxConcurrentHashing } from '../../src/auth/hashing-slots';
import { signedInResponse } from '../../src/http/auth-schemas';
import { parseTrustedProxies } from '../../src/http/trusted-proxy';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { expectFailure, expectNoSecrets, seedUser, signIn } from '../fixtures/auth-users';
import { cookieParts } from '../fixtures/cookie-parts';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const start = apiServerStart;
const minute = 60_000;
const password = 'alice correct horse';
const otherPassword = 'bob battery staple';
const wrong = 'wrong password!';
const otherAddress = '198.51.100.7';
const sessionAttributes = ['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Lax', 'Secure'];

let now = start;

function at(ms: number): Date {
  return new Date(start.getTime() + ms);
}

function publicUser(id: string, username: string) {
  return {
    id,
    username,
    displayName: username,
    isAdmin: false,
    mustChangePassword: false,
    hasPassword: true,
    passwordChangedAt: start.toISOString(),
  };
}

function sha256Hex(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

let verify: ReturnType<typeof spyOn<typeof Bun.password, 'verify'>> | undefined;

function countVerifies() {
  verify = spyOn(Bun.password, 'verify');
  return verify;
}

afterEach(() => {
  verify?.mockRestore();
  verify = undefined;
});

describe.skipIf(!databaseAvailable)('sign-in', () => {
  const trustedProxies = parseTrustedProxies('127.0.0.1');
  if (trustedProxies === undefined) throw new Error('no trusted proxy');
  const server = sharedServer({ clock: () => now, settings: { trustedProxies } });
  const login = (username: unknown, secret: unknown) => server().post('/api/auth/login', { username, password: secret });
  const loginFrom = (address: string, body: unknown) =>
    fetch(`${server().base}/api/auth/login`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { origin: server().origin, 'content-type': 'application/json', 'x-forwarded-for': address },
    });

  beforeEach(() => {
    now = start;
  });

  test('a sign-in sets a session cookie with exactly the R12 attributes, stores only the SHA-256 of its token and starts a new session each time', async () => {
    const { app, sql, get, texts } = server();
    const alice = await seedUser(app, 'alice', password);
    const bob = await seedUser(app, 'bob', otherPassword);
    const first = await login(' Alice ', password);
    expect(first.status).toBe(200);
    const [pair = '', ...attributes] = cookieParts(first.headers.get('set-cookie'));
    expect(pair).toMatch(/^fylgja_session=[A-Za-z0-9_-]{43}$/);
    expect(attributes).toEqual(sessionAttributes);
    const body = await first.json();
    expect(body).toEqual({ user: publicUser(alice.id, 'alice') });
    expect(signedInResponse.parse(body)).toEqual(body);
    const second = await login('alice', password);
    expect(second.status).toBe(200);
    expect(sessionCookieOf(second)).not.toBe(sessionCookieOf(first));
    const bobLogin = await login('bob', otherPassword);
    const tokens = [first, second].map((response) => sessionCookieOf(response).slice('fylgja_session='.length));
    const stored: { token_hash: Uint8Array }[] = await sql`select token_hash from sessions where user_id = ${alice.id}`;
    expect(stored.map((row) => Buffer.from(row.token_hash).toString('hex')).sort()).toEqual(tokens.map(sha256Hex).sort());
    for (const [response, user] of [
      [first, alice],
      [second, alice],
      [bobLogin, bob],
    ] as const) {
      expect(await (await get('/api/auth/me', sessionCookieOf(response))).json()).toEqual({
        user: publicUser(user.id, user.username),
        hasPhoto: false,
        preferences: defaultPreferences,
      });
    }
    expectNoSecrets(texts, password, otherPassword);
  });

  test('every sign-in attempt verifies a password exactly once, and any failed one answers 401 credentialsRejected', async () => {
    const { app, sql } = server();
    await seedUser(app, 'carol', password);
    await seedUser(app, 'nopass', null);
    const off = await seedUser(app, 'off', password);
    await sql`update users set disabled_at = now() where id = ${off.id}`;
    const verifies = countVerifies();
    const answers: string[] = [];
    for (const body of [
      { username: 42, password },
      { username: { name: 'carol' }, password },
      { password },
      { username: 'x', password },
      { username: 'nobody', password },
      { username: 'carol', password: null },
      { username: 'nopass', password },
      { username: 'carol', password: wrong },
      { username: 'carol', password },
      { username: 'off', password },
    ]) {
      const before = verifies.mock.calls.length;
      const response = await server().post('/api/auth/login', body);
      const text = response.status === 200 ? 'signed in' : await response.text();
      answers.push(`${JSON.stringify(body)} ${response.status} ${text} ${verifies.mock.calls.length - before}`);
    }
    expect(answers).toEqual([
      `{"username":42,"password":"${password}"} 401 {"error":"credentialsRejected"} 1`,
      `{"username":{"name":"carol"},"password":"${password}"} 401 {"error":"credentialsRejected"} 1`,
      `{"password":"${password}"} 401 {"error":"credentialsRejected"} 1`,
      `{"username":"x","password":"${password}"} 401 {"error":"credentialsRejected"} 1`,
      `{"username":"nobody","password":"${password}"} 401 {"error":"credentialsRejected"} 1`,
      '{"username":"carol","password":null} 401 {"error":"credentialsRejected"} 1',
      `{"username":"nopass","password":"${password}"} 401 {"error":"credentialsRejected"} 1`,
      `{"username":"carol","password":"${wrong}"} 401 {"error":"credentialsRejected"} 1`,
      `{"username":"carol","password":"${password}"} 200 signed in 1`,
      `{"username":"off","password":"${password}"} 403 {"error":"accountDisabled"} 1`,
    ]);
  });

  test('five failures block the sixth attempt for that username and address without verifying, while another address and another user still sign in', async () => {
    const { app, texts } = server();
    await seedUser(app, 'dave', password);
    await seedUser(app, 'erin', otherPassword);
    await expectFailure(await login('nobody', password), 401, 'credentialsRejected');
    for (let attempt = 0; attempt < 5; attempt += 1) await expectFailure(await login('dave', otherPassword), 401, 'credentialsRejected');
    const verifies = countVerifies();
    await expectFailure(await login('dave', password), 429, 'tooManyAttempts');
    expect(verifies).toHaveBeenCalledTimes(0);
    expect((await loginFrom(otherAddress, { username: 'dave', password })).status).toBe(200);
    expect((await login('erin', otherPassword)).status).toBe(200);
    for (const text of texts) {
      expect(text).not.toContain(password);
      expect(text).not.toContain(otherPassword);
    }
  });

  test('wrong guesses from addresses in one IPv6 /64 share a limit, another /64 does not', async () => {
    await seedUser(server().app, 'ida', password);
    for (let host = 1; host <= 5; host += 1) {
      await expectFailure(await loginFrom(`2001:db8:1:2::${host}`, { username: 'ida', password: wrong }), 401, 'credentialsRejected');
    }
    await expectFailure(await loginFrom('2001:db8:1:2:ffff::6', { username: 'ida', password }), 429, 'tooManyAttempts');
    expect((await loginFrom('2001:db8:1:3::1', { username: 'ida', password })).status).toBe(200);
  });

  test('sign-ins beyond the hashing limit are turned away at once without hashing, whatever the username', async () => {
    const original = Bun.password.verify.bind(Bun.password);
    const gate = Promise.withResolvers<void>();
    const spy = spyOn(Bun.password, 'verify').mockImplementation(async (secret, hash, algorithm) => {
      await gate.promise;
      return original(secret, hash, algorithm);
    });
    verify = spy;
    const early: number[] = [];
    const pending = Array.from({ length: maxConcurrentHashing + 4 }, (_, index) => login(index % 2 === 0 ? 42 : `nobody-${index}`, wrong));
    for (const answer of pending) answer.then((response) => early.push(response.status));
    for (let attempt = 0; attempt < 300 && (early.length < 4 || spy.mock.calls.length < maxConcurrentHashing); attempt += 1) {
      await Bun.sleep(10);
    }
    const turnedAway = [...early];
    const hashing = spy.mock.calls.length;
    gate.resolve();
    const statuses = (await Promise.all(pending)).map((response) => response.status);
    expect(turnedAway).toEqual([429, 429, 429, 429]);
    expect(hashing).toBe(maxConcurrentHashing);
    expect(statuses.filter((status) => status === 401)).toHaveLength(maxConcurrentHashing);
    await expectFailure(await login('nobody', wrong), 401, 'credentialsRejected');
  });

  test('twenty parallel wrong guesses for one username and address verify at most five times', async () => {
    await seedUser(server().app, 'frank', password);
    const verifies = countVerifies();
    const statuses = (await Promise.all(Array.from({ length: 20 }, () => login('frank', wrong)))).map((response) => response.status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(15);
    expect(verifies).toHaveBeenCalledTimes(5);
  });

  test('failed sign-ins count for 15 minutes on a sliding window', async () => {
    await seedUser(server().app, 'gina', password);
    const attempt = async (when: Date, secret: string, status: number) => {
      now = when;
      expect(`${when.toISOString()} ${(await login('gina', secret)).status}`).toBe(`${when.toISOString()} ${status}`);
    };
    for (let count = 0; count < 3; count += 1) await attempt(start, wrong, 401);
    for (let count = 0; count < 2; count += 1) await attempt(at(10 * minute), wrong, 401);
    await attempt(at(10 * minute), password, 429);
    await attempt(at(15 * minute - 1), password, 429);
    for (let count = 0; count < 3; count += 1) await attempt(at(15 * minute), wrong, 401);
    await attempt(at(15 * minute), password, 429);
    await attempt(at(25 * minute - 1), password, 429);
    await attempt(at(25 * minute), password, 200);
  });

  test('a right password clears the failures of its username and address, for a disabled user too', async () => {
    const { app, sql } = server();
    await seedUser(app, 'hank', password);
    const ivan = await seedUser(app, 'ivan', password);
    await sql`update users set disabled_at = now() where id = ${ivan.id}`;
    for (const [username, answer] of [
      ['hank', '200'],
      ['ivan', '403 {"error":"accountDisabled"}'],
    ] as const) {
      for (let round = 0; round < 2; round += 1) {
        for (let count = 0; count < 4; count += 1) await expectFailure(await login(username, wrong), 401, 'credentialsRejected');
        const response = await login(username, password);
        expect(response.status === 200 ? '200' : `${response.status} ${await response.text()}`).toBe(answer);
      }
    }
  });

  test('a login, registration or password change body that is not a JSON object answers 400 invalidRequest', async () => {
    const { app, post } = server();
    await seedUser(app, 'jack', password);
    const cookie = await signIn(server(), 'jack', password);
    for (const body of [['alice'], 'alice', null, 7, true]) {
      await expectFailure(await post('/api/auth/login', body), 400, 'invalidRequest');
      await expectFailure(await post('/api/auth/register', body), 400, 'invalidRequest');
      await expectFailure(await post('/api/auth/password', body, cookie), 400, 'invalidRequest');
    }
    await expectFailure(await post('/api/auth/password', { current: password, next: 1 }, cookie), 400, 'passwordInvalid');
    await expectFailure(await post('/api/auth/password', { current: password, extra: true }, cookie), 400, 'passwordInvalid');
  });

  test('me answers a stored photo and stored preferences', async () => {
    const { app, get } = server();
    const kate = await seedUser(app, 'kate', password);
    await app.preferences.change(kate.id, { theme: 'dark', colourScheme: 'nord' }, start);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(await app.photos.replace(kate.id, { contentType: 'image/png', bytes: png }, start)).toBe('saved');
    const cookie = await signIn(server(), 'kate', password);
    expect(await (await get('/api/auth/me', cookie)).json()).toEqual({
      user: publicUser(kate.id, 'kate'),
      hasPhoto: true,
      preferences: { ...defaultPreferences, theme: 'dark', colourScheme: 'nord' },
    });
  });
});

describe.skipIf(!databaseAvailable)('sign-in failure records', () => {
  test('an invalid username records no failure and idle records are swept once 15 minutes pass', async () => {
    let clock = start;
    await withServer(
      async ({ app, post }) => {
        const fail = async (username: string, times: number) => {
          for (let count = 0; count < times; count += 1) {
            await expectFailure(await post('/api/auth/login', { username, password: wrong }), 401, 'credentialsRejected');
          }
        };
        await fail('!', 6);
        expect(app.throttle.size).toBe(0);
        await fail('alice', 3);
        await fail('carol', 2);
        expect(app.throttle.size).toBe(2);
        clock = at(15 * minute);
        await fail('bob', 1);
        expect(app.throttle.size).toBe(1);
        await fail('alice', 4);
        expect(app.throttle.size).toBe(2);
      },
      { clock: () => clock },
    );
  });
});

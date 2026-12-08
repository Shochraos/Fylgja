import { beforeEach, describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { Hono } from 'hono';
import { z } from 'zod';
import type { UserRecord } from '../../src/auth/auth-store';
import { hashPassword } from '../../src/auth/password-hashing';
import { newSessionToken } from '../../src/auth/session-token';
import { adminFailures, adminGuard } from '../../src/http/admin-guard';
import type { ApiEnv } from '../../src/http/api-env';
import type { AppContext } from '../../src/http/app-context';
import { jsonBody, jsonObject, limitedJsonObject } from '../../src/http/json-body';
import { createServerApp } from '../../src/http/server-app';
import { readServerSettings } from '../../src/http/server-settings';
import { sessionGuard, signedInFailures } from '../../src/http/session-guard';
import { userJson } from '../../src/http/user-json';
import { writeFailures, writeGuards } from '../../src/http/write-guards';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { cookieParts } from '../fixtures/cookie-parts';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const start = apiServerStart;
const day = 86_400_000;
const exact = `{"a":"${'x'.repeat(65_536 - 8)}"}`;
const largeExact = `{"name":"a","rest":"${'x'.repeat(100_000 - 22)}"}`;
const clearedCookie = ['ft_session=', 'HttpOnly', 'Max-Age=0', 'Path=/', 'SameSite=Lax', 'Secure'];
const storeEnv = { DATABASE_PASSWORD: 'fixture database password', FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase };
const schema = z.object({ name: z.string(), rest: z.unknown() });

let now = start;

function testRoutes(app: AppContext): Hono<ApiEnv> {
  const writes = writeGuards(app.settings.publicUrl);
  const echo = async (c: { req: { raw: Request } }) => new Response(await c.req.raw.text());
  const signedIn = (c: { var: { user: UserRecord } }) => ({ user: c.var.user.username });
  return new Hono<ApiEnv>()
    .get('/read', writes, (c) => c.text('read'))
    .post('/echo', writes, (c) => echo(c))
    .put('/echo', writes, (c) => echo(c))
    .delete('/echo', writes, (c) => echo(c))
    .put('/large', writeGuards(app.settings.publicUrl, 100_000), (c) => echo(c))
    .post('/object', writes, jsonObject, jsonBody(schema), (c) => c.json(c.req.valid('json')))
    .post('/reader', jsonObject, jsonBody(schema), (c) => c.json(c.req.valid('json')))
    .post('/large-reader', limitedJsonObject(100_000), jsonBody(schema), (c) => c.json(c.req.valid('json')))
    .get('/plain', sessionGuard(app), (c) =>
      c.json({ user: c.var.user, session: c.var.session.userId === c.var.user.id, lastSeenAt: c.var.session.lastSeenAt.toISOString() }),
    )
    .get('/password', sessionGuard(app, { duringPasswordChange: true }), (c) => c.json(signedIn(c)))
    .get('/clears', sessionGuard(app, { clearsCookieWhenSignedOut: true }), (c) => c.json(signedIn(c)))
    .post('/session', writes, sessionGuard(app, { duringPasswordChange: true }), (c) => c.json(signedIn(c)))
    .get('/admin', sessionGuard(app), adminGuard, (c) => c.json({ admin: c.var.user.username }));
}

function streamed(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 4096) controller.enqueue(bytes.subarray(offset, offset + 4096));
      controller.close();
    },
  });
}

function endlessSpaces(): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(16_384).fill(0x20);
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1;
      if (sent > 10) controller.close();
      else controller.enqueue(chunk);
    },
  });
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')?.split(';')[0]).toBe('application/json');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ error: reason });
}

async function seedUser(app: AppContext, username: string, isAdmin = false, passwordHash: string | null = null): Promise<UserRecord> {
  const user = await app.users.create({ username, displayName: username, passwordHash, isAdmin }, start);
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function cookieFor(app: AppContext, user: UserRecord, at = start): Promise<string> {
  const { token, hash } = newSessionToken();
  await app.sessions.create(user.id, hash, at);
  return `ft_session=${token}`;
}

async function lastSeen(sql: SQL, userId: string): Promise<Date[]> {
  const rows: { last_seen_at: Date }[] = await sql`select last_seen_at from sessions where user_id = ${userId}`;
  return rows.map((row) => row.last_seen_at);
}

describe.skipIf(!databaseAvailable)('write guards', () => {
  const server = sharedServer({ testRoutes, clock: () => now });
  const call = (path: string, init: RequestInit = {}): Promise<Response> => fetch(`${server().base}${path}`, init);
  const json = (): Record<string, string> => ({ origin: server().origin, 'content-type': 'application/json' });

  beforeEach(() => {
    now = start;
  });

  test('reads pass without origin or content type', async () => {
    const response = await call('/api/test/read');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('read');
  });

  test('without a public URL a write needs an Origin equal to a local Host', async () => {
    for (const [origin, host] of [
      ['http://localhost:8080', 'localhost:8080'],
      ['http://127.0.0.1:3000', '127.0.0.1:3000'],
    ] as const) {
      const response = await call('/api/test/echo', {
        method: 'POST',
        body: '{}',
        headers: { origin, host, 'content-type': 'application/json' },
      });
      expect(`${origin} ${response.status} ${await response.text()}`).toBe(`${origin} 200 {}`);
    }
    for (const [origin, host] of [
      ['http://evil.test', 'evil.test'],
      ['http://evil.test:8080', 'evil.test:8080'],
      ['http://localhost:8081', 'localhost:8080'],
      ['http://evil.test', 'localhost:8080'],
      ['http://localhost', 'localhost'],
    ] as const) {
      const response = await call('/api/test/echo', {
        method: 'POST',
        body: '{}',
        headers: { origin, host, 'content-type': 'application/json' },
      });
      await expectFailure(response, 403, 'originRejected');
    }
    for (const method of ['POST', 'PUT', 'DELETE']) {
      await expectFailure(
        await call('/api/test/echo', { method, body: '{}', headers: { 'content-type': 'application/json' } }),
        403,
        'originRejected',
      );
      await expectFailure(
        await call('/api/test/echo', { method, body: '{}', headers: { ...json(), origin: 'http://evil.test' } }),
        403,
        'originRejected',
      );
    }
    const withoutHost = createServerApp(server().app, { testRoutes: testRoutes(server().app), accessLog: () => undefined });
    const local = { origin: 'http://localhost:8080', 'content-type': 'application/json' };
    const withHost = await withoutHost.request('http://localhost:8080/api/test/echo', {
      method: 'POST',
      body: '{}',
      headers: { ...local, host: 'localhost:8080' },
    });
    expect(withHost.status).toBe(200);
    const response = await withoutHost.request('http://localhost:8080/api/test/echo', { method: 'POST', body: '{}', headers: local });
    await expectFailure(response, 403, 'originRejected');
  });

  test('a public URL from the environment is a bare origin and the only Origin allowed to write', async () => {
    for (const [value, origin] of [
      ['https://money.example.org', 'https://money.example.org'],
      ['https://money.example.org/', 'https://money.example.org'],
      ['https://money.example.org:8443', 'https://money.example.org:8443'],
      ['http://localhost:8080', 'http://localhost:8080'],
      ['http://127.0.0.1:3000/', 'http://127.0.0.1:3000'],
    ] as const) {
      const settings = await readServerSettings({ ...storeEnv, FINANCE_TRACKER_PUBLIC_URL: value });
      if (typeof settings === 'string') throw new Error(`${value}: ${settings}`);
      expect(settings.publicUrl?.origin).toBe(origin);
    }
    for (const value of [
      'http://money.example.org',
      'https://money.example.org/app',
      'https://money.example.org/?a=1',
      'https://money.example.org/#x',
      'https://user:secret@money.example.org',
      'ftp://money.example.org',
      'money.example.org',
      'http://localhost.example.org',
    ]) {
      expect(`${value} ${await readServerSettings({ ...storeEnv, FINANCE_TRACKER_PUBLIC_URL: value })}`).toBe(`${value} publicUrlInvalid`);
    }
    const settings = await readServerSettings({ ...storeEnv, FINANCE_TRACKER_PUBLIC_URL: 'https://money.example.org' });
    if (typeof settings === 'string') throw new Error(settings);
    await withServer(
      async ({ base }) => {
        const post = (headers: Record<string, string>) =>
          fetch(`${base}/api/test/echo`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', ...headers } });
        await expectFailure(await post({ origin: base }), 403, 'originRejected');
        for (const origin of ['https://evil.example.org', 'http://money.example.org']) {
          await expectFailure(await post({ origin, host: 'money.example.org' }), 403, 'originRejected');
        }
        await expectFailure(await post({ host: 'money.example.org' }), 403, 'originRejected');
        const allowed = await post({ origin: 'https://money.example.org', host: 'anything' });
        expect(allowed.status).toBe(200);
        expect(await allowed.text()).toBe('{}');
      },
      { testRoutes, settings: { publicUrl: settings.publicUrl } },
    );
  });

  test('the guards answer in order: origin, content type, body limit, then session, and only with the write failures', async () => {
    const oversized = 'x'.repeat(65_537);
    const local = server().origin;
    const answers: [Record<string, string>, string, number, string][] = [
      [{ origin: 'http://evil.test', 'content-type': 'text/plain' }, oversized, 403, 'originRejected'],
      [{ origin: 'http://evil.test', 'content-type': 'application/json' }, oversized, 403, 'originRejected'],
      [{ origin: 'http://evil.test', 'content-type': 'text/plain' }, '{}', 403, 'originRejected'],
      [{ origin: local, 'content-type': 'text/plain' }, oversized, 400, 'invalidRequest'],
      [{ origin: local, 'content-type': 'text/plain' }, '{}', 400, 'invalidRequest'],
      [{ origin: local, 'content-type': 'application/json' }, oversized, 400, 'invalidRequest'],
      [{ origin: local, 'content-type': 'application/json' }, '{}', 401, 'signInRequired'],
    ];
    for (const [headers, body, status, reason] of answers) {
      await expectFailure(await call('/api/test/session', { method: 'POST', body, headers }), status, reason);
    }
    const plain = await call('/api/test/echo', { method: 'POST', body: '{}', headers: { ...json(), 'content-type': 'text/plain' } });
    const foreign = await call('/api/test/echo', { method: 'POST', body: '{}', headers: { ...json(), origin: 'http://evil.test' } });
    const reasons = [(await plain.json()) as { error: string }, (await foreign.json()) as { error: string }].map((body) => body.error);
    expect(reasons).toEqual([...writeFailures]);
  });

  test('a write needs a JSON content type, even without a body', async () => {
    const origin = server().origin;
    await expectFailure(await call('/api/test/echo', { method: 'DELETE', headers: { origin } }), 400, 'invalidRequest');
    for (const type of ['text/plain', 'application/jsonx']) {
      await expectFailure(
        await call('/api/test/echo', { method: 'POST', body: '{}', headers: { origin, 'content-type': type } }),
        400,
        'invalidRequest',
      );
      await expectFailure(
        await call('/api/test/reader', { method: 'POST', body: '{}', headers: { 'content-type': type } }),
        400,
        'invalidRequest',
      );
    }
    const untyped = await call('/api/test/reader', { method: 'POST', body: new TextEncoder().encode('{"name":"a"}') });
    await expectFailure(untyped, 400, 'invalidRequest');
    const deleted = await call('/api/test/echo', { method: 'DELETE', headers: json() });
    expect(deleted.status).toBe(200);
    expect(await deleted.text()).toBe('');
    for (const type of ['Application/JSON', 'application/json; charset=utf-8']) {
      const response = await call('/api/test/object', {
        method: 'POST',
        body: '{"name":"a","rest":2}',
        headers: { origin, 'content-type': type },
      });
      expect(`${type} ${response.status} ${await response.text()}`).toBe(`${type} 200 {"name":"a","rest":2}`);
    }
  });

  test('a body of 64 KiB reaches the handler intact and one byte more answers 400, streamed or not', async () => {
    expect(exact.length).toBe(65_536);
    const posted = await call('/api/test/echo', { method: 'POST', body: exact, headers: json() });
    expect(posted.status).toBe(200);
    expect(await posted.text()).toBe(exact);
    await expectFailure(await call('/api/test/echo', { method: 'POST', body: `${exact} `, headers: json() }), 400, 'invalidRequest');
    const stream = await call('/api/test/echo', { method: 'POST', body: streamed(exact), headers: json() });
    expect(stream.status).toBe(200);
    expect(await stream.text()).toBe(exact);
    await expectFailure(
      await call('/api/test/echo', { method: 'POST', body: streamed(`${exact} `), headers: json() }),
      400,
      'invalidRequest',
    );
    const object = await call('/api/test/object', {
      method: 'POST',
      body: `{"name":"a","rest":"${'x'.repeat(65_536 - 22)}"}`,
      headers: json(),
    });
    expect(await object.json()).toEqual({ name: 'a', rest: 'x'.repeat(65_536 - 22) });
  });

  test('a route may raise the body limit for itself only, and the JSON reader keeps its own limit', async () => {
    const raised = `{"a":"${'x'.repeat(100_000 - 8)}"}`;
    const ok = await call('/api/test/large', { method: 'PUT', body: raised, headers: json() });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe(raised);
    await expectFailure(await call('/api/test/large', { method: 'PUT', body: `${raised} `, headers: json() }), 400, 'invalidRequest');
    await expectFailure(await call('/api/test/echo', { method: 'PUT', body: raised, headers: json() }), 400, 'invalidRequest');
    expect(largeExact.length).toBe(100_000);
    const headers = { 'content-type': 'application/json' };
    const read = await call('/api/test/large-reader', { method: 'POST', body: largeExact, headers });
    expect(await read.json()).toEqual({ name: 'a', rest: 'x'.repeat(100_000 - 22) });
    await expectFailure(await call('/api/test/large-reader', { method: 'POST', body: `${largeExact} `, headers }), 400, 'invalidRequest');
    await expectFailure(
      await call('/api/test/large-reader', { method: 'POST', body: streamed(`${largeExact} `), headers }),
      400,
      'invalidRequest',
    );
    await expectFailure(await call('/api/test/reader', { method: 'POST', body: largeExact, headers }), 400, 'invalidRequest');
    await expectFailure(await call('/api/test/reader', { method: 'POST', body: endlessSpaces(), headers }), 400, 'invalidRequest');
  });

  test('the JSON reader passes one valid JSON object to the handler and answers invalidRequest without detail for anything else', async () => {
    const valid = await call('/api/test/object', { method: 'POST', body: '{"name":"a","rest":[1],"extra":true}', headers: json() });
    expect(await valid.json()).toEqual({ name: 'a', rest: [1] });
    const spaced = '{ "name" : "a" ,\n  "rest" : 1 }';
    const declared = await call('/api/test/object', {
      method: 'POST',
      body: spaced,
      headers: { ...json(), 'content-length': String(spaced.length) },
    });
    expect(await declared.json()).toEqual({ name: 'a', rest: 1 });
    const invalid: BodyInit[] = [
      'name=a',
      new Uint8Array([0x7b, 0x22, 0x6e, 0x61, 0x6d, 0x65, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]),
      new Uint8Array([0x7b, 0xff, 0x7d]),
      '["a"]',
      '[]',
      'null',
      '1',
      '"x"',
      '',
      '{',
      '{"name":"a"}x',
      '{"name":7}',
    ];
    for (const body of invalid) {
      const response = await call('/api/test/object', { method: 'POST', body, headers: json() });
      expect(response.status).toBe(400);
      expect(await response.text()).toBe('{"error":"invalidRequest"}');
    }
  });

  test('a live session reaches the handler with its user and session, and only an admin passes the admin guard', async () => {
    const { app } = server();
    const alice = await seedUser(app, 'alice');
    const member = await cookieFor(app, alice);
    const plain = await call('/api/test/plain', { headers: { cookie: member } });
    expect(plain.status).toBe(200);
    expect(await plain.json()).toEqual({ user: JSON.parse(JSON.stringify(alice)), session: true, lastSeenAt: start.toISOString() });
    const mustChange = await seedUser(app, 'mallory');
    await app.users.setPassword(mustChange.id, 'hash', true, start);
    const answered: string[] = [];
    for (const cookie of [undefined, await cookieFor(app, mustChange), member]) {
      const response = await call('/api/test/admin', cookie === undefined ? {} : { headers: { cookie } });
      answered.push(`${response.status} ${((await response.json()) as { error: string }).error}`);
    }
    expect(answered).toEqual(['401 signInRequired', '403 passwordChangeRequired', '403 adminRequired']);
    expect(answered.map((answer) => answer.split(' ')[1])).toEqual([...adminFailures]);
    expect(answered.slice(0, 2).map((answer) => answer.split(' ')[1])).toEqual([...signedInFailures]);
    await expectFailure(await call('/api/test/admin', { headers: { cookie: member } }), 403, 'adminRequired');
    const admin = await call('/api/test/admin', { headers: { cookie: await cookieFor(app, await seedUser(app, 'root', true)) } });
    expect(admin.status).toBe(200);
    expect(await admin.json()).toEqual({ admin: 'root' });
  });

  test('missing, malformed, unknown, expired, disabled and deleted sessions answer 401 signInRequired without a cookie change', async () => {
    const { app, sql } = server();
    const disabled = await seedUser(app, 'bob');
    const disabledCookie = await cookieFor(app, disabled);
    await sql`update users set disabled_at = now() where id = ${disabled.id}`;
    const carol = await seedUser(app, 'carol');
    const expiredCookie = await cookieFor(app, carol, new Date(start.getTime() - 8 * day));
    const dave = await seedUser(app, 'dave');
    const deletedCookie = await cookieFor(app, dave);
    await sql`delete from users where id = ${dave.id}`;
    now = new Date(start.getTime() + 60_000);
    const cookies = [undefined, 'ft_session=short', `ft_session=${newSessionToken().token}`, disabledCookie, expiredCookie, deletedCookie];
    for (const cookie of cookies) {
      const response = await call('/api/test/plain', cookie === undefined ? {} : { headers: { cookie } });
      expect(response.headers.get('set-cookie')).toBeNull();
      await expectFailure(response, 401, 'signInRequired');
    }
    expect(await lastSeen(sql, carol.id)).toEqual([]);
    expect(await lastSeen(sql, disabled.id)).toEqual([start]);
  });

  test('a signed-out request on a clearsCookieWhenSignedOut route clears the session cookie with 401', async () => {
    const response = await call('/api/test/clears', { headers: { cookie: `ft_session=${newSessionToken().token}` } });
    expect(cookieParts(response.headers.get('set-cookie'))).toEqual(clearedCookie);
    await expectFailure(response, 401, 'signInRequired');
  });

  test('a must-change session reaches only duringPasswordChange routes', async () => {
    const { app } = server();
    const user = await seedUser(app, 'hank');
    await app.users.setPassword(user.id, 'hash', true, start);
    const cookie = await cookieFor(app, user);
    await expectFailure(await call('/api/test/plain', { headers: { cookie } }), 403, 'passwordChangeRequired');
    await expectFailure(await call('/api/test/clears', { headers: { cookie } }), 403, 'passwordChangeRequired');
    const read = await call('/api/test/password', { headers: { cookie } });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ user: 'hank' });
    const write = await call('/api/test/session', { method: 'POST', headers: { ...json(), cookie } });
    expect(write.status).toBe(200);
    expect(await write.json()).toEqual({ user: 'hank' });
  });

  test('a session is touched only after 60 seconds', async () => {
    const { app, sql } = server();
    const user = await seedUser(app, 'ivan');
    const cookie = await cookieFor(app, user);
    now = new Date(start.getTime() + 59_999);
    expect(await (await call('/api/test/plain', { headers: { cookie } })).json()).toMatchObject({ lastSeenAt: start.toISOString() });
    expect(await lastSeen(sql, user.id)).toEqual([start]);
    now = new Date(start.getTime() + 60_000);
    expect(await (await call('/api/test/plain', { headers: { cookie } })).json()).toMatchObject({ lastSeenAt: now.toISOString() });
    expect(await lastSeen(sql, user.id)).toEqual([now]);
  });

  test('a sign-in removes expired sessions and keeps live sessions of other users', async () => {
    const { app, sql, get, post } = server();
    const erinPassword = 'erin correct horse';
    const frankPassword = 'frank battery staple';
    const erin = await seedUser(app, 'erin', false, await hashPassword(erinPassword));
    const frank = await seedUser(app, 'frank', false, await hashPassword(frankPassword));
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
});

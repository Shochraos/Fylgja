import { describe, expect, test } from 'bun:test';
import type { UserRecord } from '../../src/auth/auth-store';
import { userJson } from '../../src/http/user-json';
import { servedRoutes } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart } from '../fixtures/api-server';
import { seedUser } from '../fixtures/auth-users';
import { signedIn } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

type Method = 'GET' | 'PUT' | 'PATCH' | 'DELETE';

interface Member {
  readonly user: UserRecord;
  readonly cookie: string;
}

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0xff, 0x00]);
const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const later = new Date('2026-12-04T11:00:00.000Z');
const defaults = {
  locale: 'en-DE',
  weekStart: 'monday',
  theme: 'system',
  colourScheme: 'mono',
  startPage: 'dashboard',
  hideAmounts: false,
  compactTables: false,
};

let now = apiServerStart;

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function pngOfLength(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set(pngBytes.subarray(0, 8));
  return bytes;
}

function photoBodyOfLength(length: number): string {
  const prefix = '{"contentType":"image/png","data":"';
  const body = `${prefix}${'A'.repeat(length - prefix.length - 2)}"}`;
  expect(body.length).toBe(length);
  return body;
}

async function call(server: ApiServer, method: Method, path: string, cookie?: string, body?: string): Promise<Response> {
  const headers: Record<string, string> = cookie === undefined ? {} : { cookie };
  if (method !== 'GET') {
    headers.origin = server.origin;
    headers['content-type'] = 'application/json';
  }
  return fetch(`${server.base}${path}`, { method, headers, ...(body === undefined ? {} : { body }) });
}

function send(server: ApiServer, method: Method, path: string, cookie: string | undefined, body: unknown): Promise<Response> {
  return call(server, method, path, cookie, body === undefined ? undefined : JSON.stringify(body));
}

function upload(server: ApiServer, member: Member, body: unknown): Promise<Response> {
  return send(server, 'PUT', '/api/profile/photo', member.cookie, body);
}

async function expectAnswer(response: Response, status: number, reason?: string): Promise<void> {
  const text = await response.text();
  expect(`${response.status} ${text}`).toBe(`${status} ${reason === undefined ? text : `{"error":"${reason}"}`}`);
}

async function member(server: ApiServer, username: string): Promise<Member> {
  const user = await seedUser(server.app, username, null);
  return { user, cookie: await signedIn(server.app, user.id) };
}

async function me(server: ApiServer, cookie: string): Promise<{ user: unknown; hasPhoto: boolean; preferences: unknown }> {
  const response = await call(server, 'GET', '/api/auth/me', cookie);
  expect(response.status).toBe(200);
  return (await response.json()) as { user: unknown; hasPhoto: boolean; preferences: unknown };
}

async function photoRows(server: ApiServer, member: Member): Promise<unknown[]> {
  return server.sql`select content_type, updated_at from user_photos where user_id = ${member.user.id}`;
}

async function expectPhoto(server: ApiServer, cookie: string, contentType: string, bytes: Uint8Array): Promise<void> {
  const response = await call(server, 'GET', '/api/profile/photo', cookie);
  expect(response.status).toBe(200);
  expect({
    contentType: response.headers.get('content-type'),
    disposition: response.headers.get('content-disposition'),
    cache: response.headers.get('cache-control'),
    sniff: response.headers.get('x-content-type-options'),
    resource: response.headers.get('cross-origin-resource-policy'),
    policy: response.headers.get('content-security-policy'),
  }).toEqual({
    contentType,
    disposition: 'inline',
    cache: 'no-store',
    sniff: 'nosniff',
    resource: 'same-origin',
    policy: "default-src 'none'; frame-ancestors 'none'",
  });
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...bytes]);
}

describe.skipIf(!databaseAvailable)('profile', () => {
  const shared = sharedServer({ clock: () => now });

  const everyRoute: [Method, string, unknown][] = [
    ['PATCH', '/api/profile', { displayName: 'Alice' }],
    ['PUT', '/api/profile/photo', { contentType: 'image/png', data: base64(pngBytes) }],
    ['GET', '/api/profile/photo', undefined],
    ['DELETE', '/api/profile/photo', undefined],
  ];

  test('every profile route needs a session', async () => {
    const server = shared();
    const routes = (await servedRoutes()).filter((route) => route.includes('/api/profile'));
    expect([...routes].sort()).toEqual([
      'DELETE /api/profile/photo',
      'GET /api/profile/photo',
      'PATCH /api/profile',
      'PUT /api/profile/photo',
    ]);
    for (const [method, path, body] of everyRoute)
      await expectAnswer(await send(server, method, path, undefined, body), 401, 'signInRequired');
  });

  test('during a forced password change me answers 200 and every profile route passwordChangeRequired', async () => {
    const server = shared();
    const alice = await member(server, 'forced-alice');
    await server.app.users.setPassword(alice.user.id, '$argon2id$x', true, apiServerStart);
    expect(await me(server, alice.cookie)).toMatchObject({ user: { mustChangePassword: true }, hasPhoto: false, preferences: defaults });
    for (const [method, path, body] of everyRoute)
      await expectAnswer(await send(server, method, path, alice.cookie, body), 403, 'passwordChangeRequired');
    expect(await photoRows(server, alice)).toEqual([]);
    expect((await server.app.users.findById(alice.user.id))?.displayName).toBe('forced-alice');
  });

  test('PATCH /api/profile renames the user trimmed and answers the new user', async () => {
    const server = shared();
    const alice = await member(server, 'rename-alice');
    const response = await send(server, 'PATCH', '/api/profile', alice.cookie, { displayName: '  Alice Smith ' });
    expect(response.status).toBe(200);
    const renamed = { ...alice.user, displayName: 'Alice Smith' };
    expect(await response.json()).toEqual({ user: userJson(renamed) });
    expect(await server.app.users.findById(alice.user.id)).toEqual(renamed);
    expect((await me(server, alice.cookie)).user).toEqual(userJson(renamed));
  });

  test('PATCH /api/profile refuses an invalid display name and a body above 64 KiB and keeps the old name', async () => {
    const server = shared();
    const alice = await member(server, 'invalid-alice');
    for (const displayName of ['   ', '', 'x'.repeat(101), 7, null])
      await expectAnswer(await send(server, 'PATCH', '/api/profile', alice.cookie, { displayName }), 400, 'displayNameInvalid');
    await expectAnswer(await send(server, 'PATCH', '/api/profile', alice.cookie, {}), 400, 'displayNameInvalid');
    const prefix = '{"displayName":"Alice","pad":"';
    const body = `${prefix}${'x'.repeat(65_537 - prefix.length - 2)}"}`;
    expect(body.length).toBe(65_537);
    await expectAnswer(await call(server, 'PATCH', '/api/profile', alice.cookie, body), 400, 'invalidRequest');
    expect((await server.app.users.findById(alice.user.id))?.displayName).toBe('invalid-alice');
  });

  test('a PNG and a JPEG photo round trip with their content type and the global headers, and a second upload replaces the first with its time', async () => {
    const server = shared();
    const alice = await member(server, 'photo-alice');
    await expectAnswer(await upload(server, alice, { contentType: 'image/png', data: base64(pngBytes) }), 204);
    await expectPhoto(server, alice.cookie, 'image/png', pngBytes);
    expect(await photoRows(server, alice)).toEqual([{ content_type: 'image/png', updated_at: apiServerStart }]);
    now = later;
    try {
      await expectAnswer(await upload(server, alice, { contentType: 'image/jpeg', data: base64(jpegBytes) }), 204);
    } finally {
      now = apiServerStart;
    }
    await expectPhoto(server, alice.cookie, 'image/jpeg', jpegBytes);
    expect(await photoRows(server, alice)).toEqual([{ content_type: 'image/jpeg', updated_at: later }]);
    const signatureOnly = Uint8Array.of(0xff, 0xd8, 0xff);
    await expectAnswer(await upload(server, alice, { contentType: 'image/jpeg', data: base64(signatureOnly) }), 204);
    await expectPhoto(server, alice.cookie, 'image/jpeg', signatureOnly);
    expect((await me(server, alice.cookie)).hasPhoto).toBe(true);
  });

  test('the photo belongs to its user alone, and DELETE removes only the caller photo, twice with 204', async () => {
    const server = shared();
    const alice = await member(server, 'owner-alice');
    const bob = await member(server, 'owner-bob');
    await expectAnswer(await upload(server, alice, { contentType: 'image/png', data: base64(pngBytes) }), 204);
    await expectAnswer(await call(server, 'GET', '/api/profile/photo', bob.cookie), 404, 'notFound');
    await expectAnswer(await call(server, 'DELETE', '/api/profile/photo', bob.cookie), 204);
    await expectPhoto(server, alice.cookie, 'image/png', pngBytes);
    await expectAnswer(await upload(server, bob, { contentType: 'image/jpeg', data: base64(jpegBytes) }), 204);
    await expectAnswer(await call(server, 'DELETE', '/api/profile/photo', alice.cookie), 204);
    await expectAnswer(await call(server, 'DELETE', '/api/profile/photo', alice.cookie), 204);
    await expectAnswer(await call(server, 'GET', '/api/profile/photo', alice.cookie), 404, 'notFound');
    expect((await me(server, alice.cookie)).hasPhoto).toBe(false);
    await expectPhoto(server, bob.cookie, 'image/jpeg', jpegBytes);
    expect((await me(server, bob.cookie)).hasPhoto).toBe(true);
  });

  test('a photo of exactly 2 MiB is saved and one byte more answers 413 photoTooLarge', async () => {
    const server = shared();
    const alice = await member(server, 'size-alice');
    const bob = await member(server, 'size-bob');
    const largest = pngOfLength(2_097_152);
    await expectAnswer(await upload(server, alice, { contentType: 'image/png', data: base64(largest) }), 204);
    await expectPhoto(server, alice.cookie, 'image/png', largest);
    await expectAnswer(await upload(server, bob, { contentType: 'image/png', data: base64(pngOfLength(2_097_153)) }), 413, 'photoTooLarge');
    await expectAnswer(await upload(server, bob, { contentType: 'image/png', data: 'A'.repeat(3_000_000) }), 413, 'photoTooLarge');
    expect(await photoRows(server, bob)).toEqual([]);
  });

  test('refuses a mismatched, unknown, empty or badly encoded photo with photoInvalid, also before a too large size counts', async () => {
    const server = shared();
    const alice = await member(server, 'refused-alice');
    const png = base64(pngBytes);
    const twelve = pngBytes.slice(0, 12);
    const refused: unknown[] = [
      { contentType: 'image/jpeg', data: png },
      { contentType: 'image/png', data: base64(jpegBytes) },
      { contentType: 'image/png', data: base64(new TextEncoder().encode('GIF89a')) },
      { contentType: 'image/png', data: base64(Uint8Array.of(0x89, 0x50, 0x4e)) },
      { contentType: 'image/jpeg', data: base64(Uint8Array.of(0xff, 0xd8)) },
      { contentType: 'image/gif', data: png },
      { contentType: 'image/png', data: '' },
      { contentType: 'image/png' },
      { data: png },
      { contentType: 'image/png', data: 7 },
      { contentType: 'image/png', data: `data:image/png;base64,${png}` },
      { contentType: 'image/png', data: `data:AAA${png}` },
      { contentType: 'image/png', data: ` ${png}` },
      { contentType: 'image/png', data: `${png.slice(0, 8)}\n${png.slice(8)}` },
      { contentType: 'image/png', data: `${png.slice(0, 4)} ${png.slice(5)}` },
      { contentType: 'image/png', data: `${png.slice(0, 8)}\n${png.slice(9)}` },
      {
        contentType: 'image/png',
        data: base64(Uint8Array.of(...twelve, 0xfb, 0xff))
          .replaceAll('+', '-')
          .replaceAll('/', '_'),
      },
      { contentType: 'image/png', data: png.replaceAll('=', '') },
      { contentType: 'image/png', data: base64(Uint8Array.of(...twelve, 0x01)).replace(/=+$/, '') },
      { contentType: 'image/png', data: `iVBO=${png.slice(5)}` },
      { contentType: 'image/png', data: `${png.slice(0, -4)}A===` },
      { contentType: 'image/png', data: `${base64(Uint8Array.of(...twelve, 0x00)).slice(0, -3)}B==` },
      { contentType: 'image/png', data: ' '.repeat(2_900_000) },
      { contentType: 'image/png', data: `data:image/png;base64,${'A'.repeat(2_900_002)}` },
    ];
    for (const body of refused) await expectAnswer(await upload(server, alice, body), 400, 'photoInvalid');
    expect(await photoRows(server, alice)).toEqual([]);
  });

  test('a photo body of 3 MiB plus one byte answers invalidRequest before the session check, declared or streamed', async () => {
    const server = shared();
    const alice = await member(server, 'body-alice');
    const body = photoBodyOfLength(3_145_729);
    const headers = { origin: server.origin, 'content-type': 'application/json' };
    const declared = await fetch(`${server.base}/api/profile/photo`, {
      method: 'PUT',
      headers: { ...headers, 'content-length': String(body.length) },
      body,
    });
    await expectAnswer(declared, 400, 'invalidRequest');
    const bytes = new TextEncoder().encode(body);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 65_536) controller.enqueue(bytes.subarray(offset, offset + 65_536));
        controller.close();
      },
    });
    const streamed = await fetch(`${server.base}/api/profile/photo`, {
      method: 'PUT',
      headers,
      body: stream,
      duplex: 'half',
    } as RequestInit);
    await expectAnswer(streamed, 400, 'invalidRequest');
    await expectAnswer(await call(server, 'PUT', '/api/profile/photo', alice.cookie, body), 400, 'invalidRequest');
    expect(await photoRows(server, alice)).toEqual([]);
  });

  test('a photo upload from a foreign origin answers originRejected', async () => {
    const server = shared();
    const alice = await member(server, 'origin-alice');
    const response = await fetch(`${server.base}/api/profile/photo`, {
      method: 'PUT',
      headers: { cookie: alice.cookie, origin: 'http://evil.test', 'content-type': 'application/json' },
      body: JSON.stringify({ contentType: 'image/png', data: base64(pngBytes) }),
    });
    await expectAnswer(response, 403, 'originRejected');
    expect(await photoRows(server, alice)).toEqual([]);
  });

  test('a photo upload or a rename for a user deleted during the request answers signInRequired and stores nothing', async () => {
    const server = shared();
    const alice = await member(server, 'deleted-alice');
    const bob = await member(server, 'deleted-bob');
    const { photos, users } = server.app;
    const replace = photos.replace;
    const rename = users.setDisplayName;
    photos.replace = async (userId, photo, at) => {
      await server.sql`delete from users where id = ${userId}`;
      return replace.call(photos, userId, photo, at);
    };
    users.setDisplayName = async (id, displayName, at) => {
      await server.sql`delete from users where id = ${id}`;
      return rename.call(users, id, displayName, at);
    };
    try {
      await expectAnswer(await upload(server, alice, { contentType: 'image/png', data: base64(pngBytes) }), 401, 'signInRequired');
      await expectAnswer(await send(server, 'PATCH', '/api/profile', bob.cookie, { displayName: 'Bob' }), 401, 'signInRequired');
    } finally {
      photos.replace = replace;
      users.setDisplayName = rename;
    }
    expect(await server.sql`select count(*)::int as n from user_photos where user_id = ${alice.user.id}`).toEqual([{ n: 0 }]);
  });
});

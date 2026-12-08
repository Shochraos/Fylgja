import { describe, expect, test } from 'bun:test';
import type { UserRecord } from '../../src/auth/auth-store';
import { createProfileRoutes } from '../../src/http/profile-routes';
import { userJson } from '../../src/http/user-json';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart, withServer } from '../fixtures/api-server';
import { signedIn } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

type Method = 'GET' | 'PUT' | 'PATCH' | 'DELETE';

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0xff, 0x00]);
const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function pngOfLength(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set(pngBytes.subarray(0, 8));
  return bytes;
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
  return call(server, method, path, cookie, JSON.stringify(body));
}

async function expectAnswer(response: Response, status: number, reason?: string): Promise<void> {
  const text = await response.text();
  expect(`${response.status} ${text}`).toBe(`${status} ${reason === undefined ? text : `{"error":"${reason}"}`}`);
}

async function member(server: ApiServer, username: string): Promise<{ readonly user: UserRecord; readonly cookie: string }> {
  const user = await server.app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, apiServerStart);
  if (user === 'usernameTaken') throw new Error('taken');
  return { user, cookie: await signedIn(server.app, user.id) };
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

test('serves the profile routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createProfileRoutes(context))).toEqual(['PATCH /', 'PUT /photo', 'GET /photo', 'DELETE /photo']);
  });
});

describe.skipIf(!databaseAvailable)('profile routes', () => {
  test('every profile route answers signInRequired without a session', async () => {
    await withServer(async (server) => {
      const requests: [Method, string, unknown][] = [
        ['PATCH', '/api/profile', { displayName: 'Alice' }],
        ['PUT', '/api/profile/photo', { contentType: 'image/png', data: base64(pngBytes) }],
        ['GET', '/api/profile/photo', undefined],
        ['DELETE', '/api/profile/photo', undefined],
      ];
      for (const [method, path, body] of requests)
        await expectAnswer(
          await call(server, method, path, undefined, body === undefined ? undefined : JSON.stringify(body)),
          401,
          'signInRequired',
        );
    });
  });

  test('during a forced password change me answers 200 and every profile route passwordChangeRequired', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      await server.app.users.setPassword(alice.user.id, '$argon2id$x', true, apiServerStart);
      const me = await call(server, 'GET', '/api/auth/me', alice.cookie);
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({ user: { mustChangePassword: true }, hasPhoto: false, preferences: defaultPreferences });
      const requests: [Method, string, unknown][] = [
        ['PATCH', '/api/profile', { displayName: 'Alice' }],
        ['PUT', '/api/profile/photo', { contentType: 'image/png', data: base64(pngBytes) }],
        ['GET', '/api/profile/photo', undefined],
        ['DELETE', '/api/profile/photo', undefined],
      ];
      for (const [method, path, body] of requests)
        await expectAnswer(
          await call(server, method, path, alice.cookie, body === undefined ? undefined : JSON.stringify(body)),
          403,
          'passwordChangeRequired',
        );
      expect(await server.app.photos.exists(alice.user.id)).toBe(false);
      expect((await server.app.users.findById(alice.user.id))?.displayName).toBe('alice');
    });
  });

  test('PATCH /api/profile renames the user trimmed and answers the new user', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const response = await send(server, 'PATCH', '/api/profile', alice.cookie, { displayName: '  Alice Smith ' });
      expect(response.status).toBe(200);
      const renamed = { ...alice.user, displayName: 'Alice Smith' };
      expect(await response.json()).toEqual({ user: userJson(renamed) });
      expect(await server.app.users.findById(alice.user.id)).toEqual(renamed);
      const me = await call(server, 'GET', '/api/auth/me', alice.cookie);
      expect(((await me.json()) as { user: unknown }).user).toEqual(userJson(renamed));
    });
  });

  test('PATCH /api/profile refuses an invalid display name and keeps the old one', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      for (const displayName of ['   ', '', 'x'.repeat(101), 7, null])
        await expectAnswer(await send(server, 'PATCH', '/api/profile', alice.cookie, { displayName }), 400, 'displayNameInvalid');
      await expectAnswer(await send(server, 'PATCH', '/api/profile', alice.cookie, {}), 400, 'displayNameInvalid');
      expect((await server.app.users.findById(alice.user.id))?.displayName).toBe('alice');
    });
  });

  test('PATCH /api/profile keeps the 64 KiB body limit', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const prefix = '{"displayName":"Alice","pad":"';
      const body = `${prefix}${'x'.repeat(65_537 - prefix.length - 2)}"}`;
      expect(body.length).toBe(65_537);
      await expectAnswer(await call(server, 'PATCH', '/api/profile', alice.cookie, body), 400, 'invalidRequest');
      expect((await server.app.users.findById(alice.user.id))?.displayName).toBe('alice');
    });
  });

  test('a PNG and a JPEG photo round trip with their content type and the global headers', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      await expectAnswer(
        await send(server, 'PUT', '/api/profile/photo', alice.cookie, { contentType: 'image/png', data: base64(pngBytes) }),
        204,
      );
      await expectPhoto(server, alice.cookie, 'image/png', pngBytes);
      await expectAnswer(
        await send(server, 'PUT', '/api/profile/photo', alice.cookie, { contentType: 'image/jpeg', data: base64(jpegBytes) }),
        204,
      );
      await expectPhoto(server, alice.cookie, 'image/jpeg', jpegBytes);
    });
  });

  test('the photo belongs to its user alone', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const bob = await member(server, 'bob');
      await expectAnswer(
        await send(server, 'PUT', '/api/profile/photo', alice.cookie, { contentType: 'image/png', data: base64(pngBytes) }),
        204,
      );
      await expectAnswer(await call(server, 'GET', '/api/profile/photo', bob.cookie), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', '/api/profile/photo', bob.cookie), 204);
      await expectPhoto(server, alice.cookie, 'image/png', pngBytes);
    });
  });

  test('a photo of exactly 2 MiB is saved', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const largest = pngOfLength(2_097_152);
      await expectAnswer(
        await send(server, 'PUT', '/api/profile/photo', alice.cookie, { contentType: 'image/png', data: base64(largest) }),
        204,
      );
      await expectPhoto(server, alice.cookie, 'image/png', largest);
    });
  });

  test('refuses a mismatched, unknown, empty or badly encoded photo with photoInvalid', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const refused: unknown[] = [
        { contentType: 'image/jpeg', data: base64(pngBytes) },
        { contentType: 'image/png', data: base64(jpegBytes) },
        { contentType: 'image/gif', data: base64(pngBytes) },
        { contentType: 'image/png', data: '' },
        { contentType: 'image/png', data: `data:image/png;base64,${base64(pngBytes)}` },
        { contentType: 'image/png', data: `${base64(pngBytes).slice(0, 8)}\n${base64(pngBytes).slice(8)}` },
        { contentType: 'image/png', data: base64(pngBytes).replaceAll('=', '') },
        { contentType: 'image/png' },
        { data: base64(pngBytes) },
        { contentType: 'image/png', data: 7 },
      ];
      for (const body of refused)
        await expectAnswer(await send(server, 'PUT', '/api/profile/photo', alice.cookie, body), 400, 'photoInvalid');
      expect(await server.app.photos.exists(alice.user.id)).toBe(false);
    });
  });

  test('a photo of 2 MiB plus one byte answers 413 photoTooLarge', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const data = base64(pngOfLength(2_097_153));
      await expectAnswer(
        await send(server, 'PUT', '/api/profile/photo', alice.cookie, { contentType: 'image/png', data }),
        413,
        'photoTooLarge',
      );
      expect(await server.app.photos.exists(alice.user.id)).toBe(false);
    });
  });

  test('without a session a photo body of 3 MiB plus one byte answers invalidRequest before the session check', async () => {
    await withServer(async (server) => {
      const prefix = '{"contentType":"image/png","data":"';
      const body = `${prefix}${'A'.repeat(3_145_729 - prefix.length - 2)}"}`;
      expect(body.length).toBe(3_145_729);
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
    });
  });

  test('a photo body of 3 MiB plus one byte answers invalidRequest', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const prefix = '{"contentType":"image/png","data":"';
      const body = `${prefix}${'A'.repeat(3_145_729 - prefix.length - 2)}"}`;
      expect(body.length).toBe(3_145_729);
      await expectAnswer(await call(server, 'PUT', '/api/profile/photo', alice.cookie, body), 400, 'invalidRequest');
      expect(await server.app.photos.exists(alice.user.id)).toBe(false);
    });
  });

  test('a photo upload from a foreign origin answers originRejected', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const response = await fetch(`${server.base}/api/profile/photo`, {
        method: 'PUT',
        headers: { cookie: alice.cookie, origin: 'http://evil.test', 'content-type': 'application/json' },
        body: JSON.stringify({ contentType: 'image/png', data: base64(pngBytes) }),
      });
      await expectAnswer(response, 403, 'originRejected');
      expect(await server.app.photos.exists(alice.user.id)).toBe(false);
    });
  });

  test('GET without a photo answers notFound and DELETE answers 204 twice', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      await expectAnswer(await call(server, 'GET', '/api/profile/photo', alice.cookie), 404, 'notFound');
      await expectAnswer(
        await send(server, 'PUT', '/api/profile/photo', alice.cookie, { contentType: 'image/png', data: base64(pngBytes) }),
        204,
      );
      await expectAnswer(await call(server, 'DELETE', '/api/profile/photo', alice.cookie), 204);
      await expectAnswer(await call(server, 'DELETE', '/api/profile/photo', alice.cookie), 204);
      await expectAnswer(await call(server, 'GET', '/api/profile/photo', alice.cookie), 404, 'notFound');
      expect(((await (await call(server, 'GET', '/api/auth/me', alice.cookie)).json()) as { hasPhoto: boolean }).hasPhoto).toBe(false);
    });
  });

  test('a photo upload for a user deleted during the request answers signInRequired', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const replace = server.app.photos.replace.bind(server.app.photos);
      server.app.photos.replace = async (userId, photo, now) => {
        await server.sql`delete from users where id = ${userId}`;
        return replace(userId, photo, now);
      };
      await expectAnswer(
        await send(server, 'PUT', '/api/profile/photo', alice.cookie, { contentType: 'image/png', data: base64(pngBytes) }),
        401,
        'signInRequired',
      );
    });
  });

  test('a rename for a user deleted during the request answers signInRequired', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const rename = server.app.users.setDisplayName.bind(server.app.users);
      server.app.users.setDisplayName = async (id, displayName, now) => {
        await server.sql`delete from users where id = ${id}`;
        return rename(id, displayName, now);
      };
      await expectAnswer(await send(server, 'PATCH', '/api/profile', alice.cookie, { displayName: 'Alice' }), 401, 'signInRequired');
    });
  });
});

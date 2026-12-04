import { describe, expect, test } from 'bun:test';
import { hashPassword } from '../src/auth/password-hashing';
import { adminSettingsRoutes, parseSettingsUpdate } from '../src/http/admin-settings-routes';
import { type ApiServer, apiServerStart, sessionCookieOf, withServer } from './fixtures/api-server';
import { databaseAvailable } from './fixtures/test-database';

const password = 'a long enough passphrase';

async function signedInAdmin(server: ApiServer): Promise<string> {
  const user = await server.app.users.create(
    { username: 'root', displayName: 'Root', passwordHash: await hashPassword(password), isAdmin: true },
    apiServerStart,
  );
  if (user === 'usernameTaken') throw new Error('taken');
  return sessionCookieOf(await server.post('/api/auth/login', { username: 'root', password }));
}

test('declares the admin settings routes', () => {
  expect(adminSettingsRoutes.map((spec) => `${spec.access} ${spec.method} ${spec.path}`)).toEqual([
    'admin GET /api/admin/settings',
    'admin PUT /api/admin/settings',
  ]);
});

test('parseSettingsUpdate accepts only an optional boolean registrationOpen', () => {
  expect(parseSettingsUpdate({})).toEqual({});
  expect(parseSettingsUpdate({ registrationOpen: true })).toEqual({ registrationOpen: true });
  expect(parseSettingsUpdate({ registrationOpen: false })).toEqual({ registrationOpen: false });
  expect(parseSettingsUpdate({ registrationOpen: 'true' })).toBe('invalidRequest');
  expect(parseSettingsUpdate({ registrationOpen: null })).toBe('invalidRequest');
  expect(parseSettingsUpdate({ registrationOpen: true, oidc: null })).toBe('invalidRequest');
  expect(parseSettingsUpdate({ publicUrl: 'https://x.test' })).toBe('invalidRequest');
});

describe.skipIf(!databaseAvailable)('admin settings routes', () => {
  test('reads the settings with no OIDC and no public URL', async () => {
    await withServer(async (server) => {
      const cookie = await signedInAdmin(server);
      const response = await server.get('/api/admin/settings', cookie);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ registrationOpen: false, oidc: null, publicUrl: null });
    });
  });

  test('reports the configured public URL', async () => {
    const publicUrl = new URL('https://finance.example.test');
    await withServer(
      async (server) => {
        const cookie = await signedInAdmin(server);
        expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual({
          registrationOpen: false,
          oidc: null,
          publicUrl: 'https://finance.example.test',
        });
      },
      { settings: { publicUrl } },
    );
  });

  test('the registration switch changes the sign-in options', async () => {
    await withServer(async (server) => {
      const cookie = await signedInAdmin(server);
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
      expect((await server.send('PUT', '/api/admin/settings', { registrationOpen: true }, cookie)).status).toBe(204);
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: true, oidc: null });
      expect(await (await server.get('/api/admin/settings', cookie)).json()).toMatchObject({ registrationOpen: true });
      expect((await server.send('PUT', '/api/admin/settings', {}, cookie)).status).toBe(204);
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: true, oidc: null });
      expect((await server.send('PUT', '/api/admin/settings', { registrationOpen: false }, cookie)).status).toBe(204);
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
    });
  });

  test('refuses unknown keys and non-boolean values and changes nothing', async () => {
    await withServer(async (server) => {
      const cookie = await signedInAdmin(server);
      for (const body of [{ registrationOpen: 'yes' }, { registrationOpen: true, extra: 1 }, { oidc: null }]) {
        const response = await server.send('PUT', '/api/admin/settings', body, cookie);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalidRequest' });
      }
      expect((await server.app.appSettings.read()).registrationOpen).toBe(false);
    });
  });
});

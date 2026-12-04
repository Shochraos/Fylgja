import { describe, expect, test } from 'bun:test';
import { OidcClient } from '../src/auth/oidc-client';
import { hashPassword } from '../src/auth/password-hashing';
import { sealText } from '../src/crypto/sealed-text';
import { createAdminSettingsRoutes, parseSettingsUpdate } from '../src/http/admin-settings-routes';
import { routeKeys, servedRoutes, withOfflineContext } from './fixtures/api-routes';
import { type ApiServer, apiServerStart, sessionCookieOf, withServer } from './fixtures/api-server';
import { type FakeOidcProvider, startFakeOidcProvider } from './fixtures/fake-oidc-provider';
import { newKey } from './fixtures/postgres-store';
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

test('serves the admin settings routes', async () => {
  expect(await withOfflineContext((context) => routeKeys(createAdminSettingsRoutes(context)))).toEqual(['GET /', 'PUT /']);
  expect((await servedRoutes()).filter((route) => route.includes(' /api/admin/settings'))).toEqual([
    'GET /api/admin/settings',
    'PUT /api/admin/settings',
  ]);
});

test('parseSettingsUpdate accepts an optional boolean registrationOpen and an optional oidc', () => {
  expect(parseSettingsUpdate({})).toEqual({});
  expect(parseSettingsUpdate({ registrationOpen: true })).toEqual({ registrationOpen: true });
  expect(parseSettingsUpdate({ registrationOpen: false })).toEqual({ registrationOpen: false });
  expect(parseSettingsUpdate({ registrationOpen: 'true' })).toBe('invalidRequest');
  expect(parseSettingsUpdate({ registrationOpen: null })).toBe('invalidRequest');
  expect(parseSettingsUpdate({ registrationOpen: true, oidc: null })).toEqual({ registrationOpen: true, oidc: null });
  expect(parseSettingsUpdate({ oidc: { issuer: 'https://id.example.test', clientId: 'a', label: 'L' } })).toEqual({
    oidc: { issuer: new URL('https://id.example.test/'), clientId: 'a', label: 'L' },
  });
  expect(parseSettingsUpdate({ oidc: { issuer: 'https://id.example.test' } })).toBe('invalidRequest');
  expect(parseSettingsUpdate({ oidc: 'on' })).toBe('invalidRequest');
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
      const bodies = [
        { registrationOpen: 'yes' },
        { registrationOpen: null },
        { registrationOpen: true, extra: 1 },
        { oidc: {} },
        { oidc: [] },
        { oidc: 'on' },
        { registrationOpen: true, oidc: { issuer: 'https://id.example.test', clientId: 'a', label: 'L', extra: 1 } },
        [],
      ];
      for (const body of bodies) {
        const response = await server.send('PUT', '/api/admin/settings', body, cookie);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalidRequest' });
      }
      expect((await server.app.appSettings.read()).registrationOpen).toBe(false);
    });
  });
});

const publicUrl = new URL('https://finance.example.test');

async function withProvider(run: (server: ApiServer, provider: FakeOidcProvider, cookie: string) => Promise<void>, withPublicUrl = true) {
  const provider = await startFakeOidcProvider();
  try {
    await withServer(async (server) => run(server, provider, await signedInAdmin(server)), {
      settings: withPublicUrl ? { publicUrl } : {},
      oidcClient: new OidcClient({ allowInsecureRequests: true }),
    });
  } finally {
    provider.stop();
  }
}

function oidcBody(provider: FakeOidcProvider, overrides: Record<string, unknown> = {}) {
  return { issuer: provider.issuer.href, clientId: provider.clientId, clientSecret: provider.clientSecret, label: 'Company', ...overrides };
}

describe.skipIf(!databaseAvailable)('admin OIDC settings', () => {
  test('saves a discovered provider and never returns the secret', async () => {
    await withProvider(async (server, provider, cookie) => {
      const saved = await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie);
      expect(saved.status).toBe(204);
      const read = await server.get('/api/admin/settings', cookie);
      expect(await read.json()).toEqual({
        registrationOpen: false,
        oidc: { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Company', clientSecretSet: true },
        publicUrl: 'https://finance.example.test',
      });
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: { label: 'Company' } });
      for (const text of server.texts) expect(text).not.toContain(provider.clientSecret);
      const [row]: { secret: Uint8Array }[] = await server.sql`select oidc_client_secret_ciphertext as secret from app_settings`;
      expect(Buffer.from(row?.secret ?? []).includes(Buffer.from(provider.clientSecret))).toBe(false);
    });
  });

  test('reports a secret sealed under another key as not set', async () => {
    await withProvider(async (server, provider, cookie) => {
      expect((await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie)).status).toBe(204);
      const foreign = await sealText(await newKey(), 'oidc-client-secret', provider.clientSecret);
      await server.sql`update app_settings set oidc_client_secret_ciphertext = ${foreign}`;
      expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual({
        registrationOpen: false,
        oidc: { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Company', clientSecretSet: false },
        publicUrl: 'https://finance.example.test',
      });
    });
  });

  test('keeps the stored secret when an update omits it, and requires one at first', async () => {
    await withProvider(async (server, provider, cookie) => {
      const withoutSecret = { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Renamed' };
      const first = await server.send('PUT', '/api/admin/settings', { oidc: withoutSecret }, cookie);
      expect(first.status).toBe(400);
      expect(await first.json()).toEqual({ error: 'invalidRequest' });
      expect((await server.app.appSettings.read()).oidc).toBeNull();
      expect((await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie)).status).toBe(204);
      const before = (await server.app.appSettings.read()).oidc?.clientSecretCiphertext;
      expect((await server.send('PUT', '/api/admin/settings', { oidc: withoutSecret }, cookie)).status).toBe(204);
      const after = (await server.app.appSettings.read()).oidc;
      expect(after?.label).toBe('Renamed');
      expect(after?.clientSecretCiphertext).toEqual(before ?? new Uint8Array([0]));
    });
  });

  test('re-saving the same issuer spelled differently keeps the stored secret', async () => {
    const provider = await startFakeOidcProvider({ hostname: 'localhost' });
    try {
      await withServer(
        async (server) => {
          const cookie = await signedInAdmin(server);
          expect((await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie)).status).toBe(204);
          const before = await server.app.appSettings.read();
          const port = provider.issuer.port;
          for (const issuer of [`http://LOCALHOST:${port}/`, `http://localhost:${port}`, `HTTP://LocalHost:${port}`]) {
            const oidc = { issuer, clientId: provider.clientId, label: 'Company' };
            expect((await server.send('PUT', '/api/admin/settings', { oidc }, cookie)).status).toBe(204);
            expect(await server.app.appSettings.read()).toEqual(before);
          }
        },
        { settings: { publicUrl }, oidcClient: new OidcClient({ allowInsecureRequests: true }) },
      );
    } finally {
      provider.stop();
    }
  });

  test('changing the issuer or client ID without a new secret is refused and changes nothing', async () => {
    await withProvider(async (server, provider, cookie) => {
      expect((await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie)).status).toBe(204);
      const before = await server.app.appSettings.read();
      const other = await startFakeOidcProvider();
      try {
        const changes = [
          { issuer: other.issuer.href, clientId: provider.clientId, label: 'Company' },
          { issuer: provider.issuer.href, clientId: 'another-client', label: 'Company' },
        ];
        for (const oidc of changes) {
          const response = await server.send('PUT', '/api/admin/settings', { oidc }, cookie);
          expect(response.status).toBe(400);
          expect(await response.json()).toEqual({ error: 'invalidRequest' });
          expect(await server.app.appSettings.read()).toEqual(before);
        }
      } finally {
        other.stop();
      }
    });
  });

  test('an unreachable issuer answers oidcDiscoveryFailed and stores nothing', async () => {
    await withProvider(async (server, provider, cookie) => {
      const body = { registrationOpen: true, oidc: oidcBody(provider, { issuer: 'http://127.0.0.1:1/' }) };
      const response = await server.send('PUT', '/api/admin/settings', body, cookie);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'oidcDiscoveryFailed' });
      expect(await server.app.appSettings.read()).toEqual({ registrationOpen: false, oidc: null });
    });
  });

  test('without a public URL OIDC cannot be enabled', async () => {
    await withProvider(async (server, provider, cookie) => {
      const response = await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'publicUrlMissing' });
      expect((await server.app.appSettings.read()).oidc).toBeNull();
    }, false);
  });

  test('null disables OIDC', async () => {
    await withProvider(async (server, provider, cookie) => {
      expect((await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie)).status).toBe(204);
      expect((await server.send('PUT', '/api/admin/settings', { oidc: null }, cookie)).status).toBe(204);
      expect(await (await server.get('/api/admin/settings', cookie)).json()).toMatchObject({ oidc: null });
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
    });
  });
});

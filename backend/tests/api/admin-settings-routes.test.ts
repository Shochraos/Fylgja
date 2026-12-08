import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { OidcClient, type OidcProvider } from '../../src/auth/oidc-client';
import { hashPassword } from '../../src/auth/password-hashing';
import type { AppConfig } from '../../src/config/app-config';
import { parseConfigDocument } from '../../src/config/config-document';
import { sealText } from '../../src/crypto/sealed-text';
import { createAdminSettingsRoutes, parseSettingsUpdate } from '../../src/http/admin-settings-routes';
import { routeKeys, servedRoutes, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, type ApiServerOptions, apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { type FakeOidcProvider, startFakeOidcProvider } from '../fixtures/fake-oidc-provider';
import { newKey } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const password = 'a long enough passphrase';
const defaults = { registrationOpen: false, oidc: null, sync: { enabled: true, time: '06:00' }, productId: null, publicUrl: null };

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

test('parseSettingsUpdate accepts a sync change with at least one known key and a valid product ID or null', () => {
  expect(parseSettingsUpdate({ sync: { enabled: false } })).toEqual({ sync: { enabled: false } });
  expect(parseSettingsUpdate({ sync: { time: '07:30' } })).toEqual({ sync: { time: { hour: 7, minute: 30 } } });
  expect(parseSettingsUpdate({ sync: { enabled: true, time: '00:00' } })).toEqual({
    sync: { enabled: true, time: { hour: 0, minute: 0 } },
  });
  expect(parseSettingsUpdate({ productId: 'ABC_123-x' })).toEqual({ productId: 'ABC_123-x' });
  expect(parseSettingsUpdate({ productId: null })).toEqual({ productId: null });
  for (const body of [
    { sync: {} },
    { sync: null },
    { sync: [] },
    { sync: { enabled: 'yes' } },
    { sync: { enabled: null } },
    { sync: { time: '7:30' } },
    { sync: { time: '24:00' } },
    { sync: { time: 730 } },
    { sync: { time: null } },
    { sync: { enabled: true, extra: 1 } },
    { productId: 'bad!' },
    { productId: '' },
    { productId: 'x'.repeat(26) },
    { productId: 7 },
    { productId: 'GOOD1', sync: { time: 'late' } },
  ]) {
    expect(parseSettingsUpdate(body)).toBe('invalidRequest');
  }
});

describe.skipIf(!databaseAvailable)('admin settings routes', () => {
  test('reads the settings with no OIDC and no public URL', async () => {
    await withServer(async (server) => {
      const cookie = await signedInAdmin(server);
      const response = await server.get('/api/admin/settings', cookie);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(defaults);
    });
  });

  test('reports the configured public URL', async () => {
    const publicUrl = new URL('https://finance.example.test');
    await withServer(
      async (server) => {
        const cookie = await signedInAdmin(server);
        expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual({
          ...defaults,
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
        { sync: {} },
        { sync: { time: '7:30' } },
        { sync: { enabled: 'yes' } },
        { sync: { enabled: true, extra: 1 } },
        { productId: 'bad!' },
        { registrationOpen: true, productId: 'GOODPRODUCT1', sync: { time: '25:00' } },
        [],
      ];
      const before = await readFile(server.configPath);
      for (const body of bodies) {
        const response = await server.send('PUT', '/api/admin/settings', body, cookie);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalidRequest' });
      }
      expect(await readFile(server.configPath)).toEqual(before);
      expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual(defaults);
    });
  });

  test('changes each file setting alone and keeps the others, in memory and in the file', async () => {
    await withServer(async (server) => {
      const cookie = await signedInAdmin(server);
      const steps: [Record<string, unknown>, Record<string, unknown>][] = [
        [{ sync: { enabled: false } }, { sync: { enabled: false, time: '06:00' } }],
        [{ sync: { time: '07:30' } }, { sync: { enabled: false, time: '07:30' } }],
        [{ productId: 'ABC_123-x' }, { sync: { enabled: false, time: '07:30' }, productId: 'ABC_123-x' }],
        [{ registrationOpen: true }, { sync: { enabled: false, time: '07:30' }, productId: 'ABC_123-x', registrationOpen: true }],
        [
          { productId: null, sync: { enabled: true } },
          { sync: { enabled: true, time: '07:30' }, registrationOpen: true },
        ],
      ];
      for (const [body, expected] of steps) {
        expect((await server.send('PUT', '/api/admin/settings', body, cookie)).status).toBe(204);
        expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual({ ...defaults, ...expected });
        expect(parseConfigDocument(await readFile(server.configPath, 'utf8'))).toEqual(server.app.config.current());
      }
      expect(server.app.config.current()).toEqual({
        sync: { enabled: true, time: { hour: 7, minute: 30 } },
        productId: null,
        registrationOpen: true,
        oidc: null,
      });
    });
  });

  test('a failed write answers settingsWriteFailed and changes nothing', async () => {
    await withServer(
      async (server) => {
        const cookie = await signedInAdmin(server);
        const before = await readFile(server.configPath);
        const response = await server.send('PUT', '/api/admin/settings', { registrationOpen: true, productId: 'WRITEFAIL1' }, cookie);
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: 'settingsWriteFailed' });
        expect(await readFile(server.configPath)).toEqual(before);
        expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual(defaults);
        expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
      },
      { configWrite: async () => 'configUnwritable' },
    );
  });

  test('two changes sent at once both land', async () => {
    await withServer(async (server) => {
      const cookie = await signedInAdmin(server);
      const [sync, registration] = await Promise.all([
        server.send('PUT', '/api/admin/settings', { sync: { time: '05:15' } }, cookie),
        server.send('PUT', '/api/admin/settings', { registrationOpen: true }, cookie),
      ]);
      expect([sync.status, registration.status]).toEqual([204, 204]);
      expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual({
        ...defaults,
        registrationOpen: true,
        sync: { enabled: true, time: '05:15' },
      });
      expect(parseConfigDocument(await readFile(server.configPath, 'utf8'))).toEqual(server.app.config.current());
    });
  });

  test('config subscribers see a sync change', async () => {
    await withServer(async (server) => {
      const cookie = await signedInAdmin(server);
      const seen: AppConfig['sync'][] = [];
      const unsubscribe = server.app.config.subscribe((config) => {
        seen.push(config.sync);
      });
      try {
        expect((await server.send('PUT', '/api/admin/settings', { sync: { enabled: false, time: '21:45' } }, cookie)).status).toBe(204);
        expect(seen).toEqual([{ enabled: false, time: { hour: 21, minute: 45 } }]);
      } finally {
        unsubscribe();
      }
    });
  });
});

const publicUrl = new URL('https://finance.example.test');

async function withProvider(
  run: (server: ApiServer, provider: FakeOidcProvider, cookie: string) => Promise<void>,
  withPublicUrl = true,
  options: ApiServerOptions = {},
) {
  const provider = await startFakeOidcProvider();
  try {
    await withServer(async (server) => run(server, provider, await signedInAdmin(server)), {
      settings: withPublicUrl ? { publicUrl } : {},
      oidcClient: new OidcClient({ allowInsecureRequests: true }),
      ...options,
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
        ...defaults,
        oidc: { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Company', clientSecretSet: true },
        publicUrl: 'https://finance.example.test',
      });
      expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: { label: 'Company' } });
      for (const text of server.texts) expect(text).not.toContain(provider.clientSecret);
      const file = await readFile(server.configPath, 'utf8');
      expect(file).not.toContain(provider.clientSecret);
      const stored = server.app.config.current().oidc;
      if (stored === null) throw new Error('not stored');
      expect(file).toContain(`  clientSecret: ${Buffer.from(stored.clientSecretCiphertext).toString('base64')}\n`);
      expect(Buffer.from(stored.clientSecretCiphertext).includes(Buffer.from(provider.clientSecret))).toBe(false);
      expect(parseConfigDocument(file)).toEqual(server.app.config.current());
    });
  });

  test('a config saved under another session key shows the secret as not set and hides OIDC', async () => {
    let saved: AppConfig | undefined;
    await withProvider(async (server, provider, cookie) => {
      expect((await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie)).status).toBe(204);
      const parsed = parseConfigDocument(await readFile(server.configPath, 'utf8'));
      if ('kind' in parsed) throw new Error(parsed.kind);
      saved = parsed;
    });
    if (saved === undefined) throw new Error('not saved');
    const config = saved;
    await withServer(
      async (server) => {
        const cookie = await signedInAdmin(server);
        expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual({
          ...defaults,
          oidc: { issuer: config.oidc?.issuer, clientId: config.oidc?.clientId, label: 'Company', clientSecretSet: false },
          publicUrl: 'https://finance.example.test',
        });
        expect(await (await server.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
      },
      { settings: { publicUrl }, config },
    );
  });

  test('reports a secret sealed under another key as not set', async () => {
    await withProvider(async (server, provider, cookie) => {
      expect((await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie)).status).toBe(204);
      const foreign = await sealText(await newKey(), 'oidc-client-secret', provider.clientSecret);
      const changed = await server.app.config.update((current) =>
        current.oidc === null ? 'oidcMissing' : { ...current, oidc: { ...current.oidc, clientSecretCiphertext: foreign } },
      );
      expect(changed).toBe('saved');
      expect(await (await server.get('/api/admin/settings', cookie)).json()).toEqual({
        ...defaults,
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

  test('a label with a lone surrogate is refused and the file is unchanged', async () => {
    await withProvider(async (server, provider, cookie) => {
      const before = await readFile(server.configPath);
      const response = await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider, { label: 'x\ud800y' }) }, cookie);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalidRequest' });
      expect(await readFile(server.configPath)).toEqual(before);
      expect(server.app.config.current().oidc).toBeNull();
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

  test('keeping the secret is refused and nothing is written when another change moved the issuer meanwhile', async () => {
    let gate = Promise.resolve();
    let entered = () => {};
    class GatedOidcClient extends OidcClient {
      override async discover(issuer: URL): Promise<OidcProvider | 'oidcDiscoveryFailed'> {
        entered();
        await gate;
        return super.discover(issuer);
      }
    }
    const other = await startFakeOidcProvider();
    try {
      await withProvider(
        async (server, provider, cookie) => {
          expect((await server.send('PUT', '/api/admin/settings', { oidc: oidcBody(provider) }, cookie)).status).toBe(204);
          let open = () => {};
          gate = new Promise<void>((resolve) => {
            open = resolve;
          });
          const discovering = new Promise<void>((resolve) => {
            entered = resolve;
          });
          const keep = { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Renamed' };
          const pending = server.send('PUT', '/api/admin/settings', { oidc: keep }, cookie);
          await discovering;
          const clientSecretCiphertext = await sealText(server.app.sessionKey, 'oidc-client-secret', other.clientSecret);
          const moved = { issuer: other.issuer.href, clientId: provider.clientId, clientSecretCiphertext, label: 'Moved' };
          expect(await server.app.config.update((current) => ({ ...current, oidc: moved }))).toBe('saved');
          const before = await readFile(server.configPath);
          open();
          const response = await pending;
          expect(response.status).toBe(400);
          expect(await response.json()).toEqual({ error: 'invalidRequest' });
          expect(await readFile(server.configPath)).toEqual(before);
          expect(server.app.config.current().oidc).toEqual(moved);
        },
        true,
        { oidcClient: new GatedOidcClient({ allowInsecureRequests: true }) },
      );
    } finally {
      other.stop();
    }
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

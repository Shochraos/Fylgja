import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import type { FinTSTransport } from 'lib-fints';
import { OidcClient, type OidcProvider } from '../../src/auth/oidc-client';
import { hashPassword } from '../../src/auth/password-hashing';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { type AppConfig, defaultAppConfig } from '../../src/config/app-config';
import { parseConfigDocument } from '../../src/config/config-document';
import { writeConfigText } from '../../src/config/config-file';
import { sealText } from '../../src/crypto/sealed-text';
import type { AppContext } from '../../src/http/app-context';
import { bankLogins, depots } from '../../src/storage/schema';
import { type ApiServer, apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { type FakeOidcProvider, startFakeOidcProvider } from '../fixtures/fake-oidc-provider';
import { newKey } from '../fixtures/postgres-store';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const password = 'a long enough passphrase';
const defaults = { registrationOpen: false, oidc: null, sync: { enabled: true, time: '06:00' }, productId: null, publicUrl: null };
const publicUrl = new URL('https://finance.example.test');

async function signedInAdmin(server: ApiServer): Promise<string> {
  const user = await server.app.users.create(
    { username: 'root', displayName: 'Root', passwordHash: await hashPassword(password), isAdmin: true },
    apiServerStart,
  );
  if (user === 'usernameTaken') throw new Error('taken');
  return sessionCookieOf(await server.post('/api/auth/login', { username: 'root', password }));
}

function oidcBody(provider: FakeOidcProvider, overrides: Record<string, unknown> = {}) {
  return { issuer: provider.issuer.href, clientId: provider.clientId, clientSecret: provider.clientSecret, label: 'Company', ...overrides };
}

function countingTransport() {
  let built = 0;
  const refuse: FinTSTransport = () => Promise.reject(new Error('offline'));
  return {
    transport: () => {
      built += 1;
      return refuse;
    },
    built: () => built,
  };
}

async function storedLogin(app: AppContext): Promise<string> {
  const id = crypto.randomUUID();
  await app.db.insert(bankLogins).values({ id, loginKey: id, bankCode: '50010517', updatedAt: new Date() });
  expect(await app.bankCredentials.save(id, { username: fakeIng.userId, pin: fakeIng.pin }, new Date())).toBe('saved');
  return id;
}

async function lastResult(app: AppContext, loginId: string) {
  const [row] = await app.db
    .select({ result: bankLogins.lastRunResult, reason: bankLogins.lastRunReason })
    .from(bankLogins)
    .where(eq(bankLogins.id, loginId));
  return row;
}

describe.skipIf(!databaseAvailable)('admin settings', () => {
  let provider: FakeOidcProvider;

  beforeAll(async () => {
    provider = await startFakeOidcProvider();
  });

  afterAll(() => {
    provider.stop();
  });

  describe('without a public URL', () => {
    let failWrites = false;
    const bank = countingTransport();
    const server = sharedServer({
      configWrite: (path, text) => (failWrites ? Promise.resolve('configUnwritable') : writeConfigText(path, text)),
      oidcClient: new OidcClient({ allowInsecureRequests: true }),
      bankTransport: bank.transport,
    });
    let cookie = '';

    beforeAll(async () => {
      cookie = await signedInAdmin(server());
    });

    beforeEach(async () => {
      failWrites = false;
      expect(await server().app.config.update(() => defaultAppConfig)).toBe('saved');
    });

    const put = (body: unknown) => server().send('PUT', '/api/admin/settings', body, cookie);
    const read = async () => (await server().get('/api/admin/settings', cookie)).json();
    const options = async () => (await server().get('/api/auth/options')).json();

    test('reads the settings with no OIDC and no public URL', async () => {
      const response = await server().get('/api/admin/settings', cookie);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(defaults);
    });

    test('the registration switch changes the sign-in options', async () => {
      expect(await options()).toEqual({ registration: false, oidc: null });
      expect((await put({ registrationOpen: true })).status).toBe(204);
      expect(await options()).toEqual({ registration: true, oidc: null });
      expect(await read()).toMatchObject({ registrationOpen: true });
      expect((await put({})).status).toBe(204);
      expect(await options()).toEqual({ registration: true, oidc: null });
      expect((await put({ registrationOpen: false })).status).toBe(204);
      expect(await options()).toEqual({ registration: false, oidc: null });
    });

    test('refuses unknown keys, wrong types and invalid values and changes nothing', async () => {
      const bodies = [
        { registrationOpen: 'yes' },
        { registrationOpen: 'true' },
        { registrationOpen: null },
        { registrationOpen: true, extra: 1 },
        { publicUrl: 'https://x.test' },
        { oidc: {} },
        { oidc: [] },
        { oidc: 'on' },
        { oidc: { issuer: 'https://id.example.test' } },
        { registrationOpen: true, oidc: { issuer: 'https://id.example.test', clientId: 'a', label: 'L', extra: 1 } },
        { sync: {} },
        { sync: null },
        { sync: [] },
        { sync: { time: '7:30' } },
        { sync: { time: '24:00' } },
        { sync: { time: 730 } },
        { sync: { time: null } },
        { sync: { enabled: 'yes' } },
        { sync: { enabled: null } },
        { sync: { enabled: true, extra: 1 } },
        { productId: 'bad!' },
        { productId: '' },
        { productId: 'x'.repeat(26) },
        { productId: 7 },
        { productId: 'GOOD1', sync: { time: 'late' } },
        { registrationOpen: true, productId: 'GOODPRODUCT1', sync: { time: '25:00' } },
        [],
      ];
      const before = await readFile(server().configPath);
      for (const body of bodies) {
        const response = await put(body);
        expect(`${JSON.stringify(body)} ${response.status} ${await response.text()}`).toBe(
          `${JSON.stringify(body)} 400 {"error":"invalidRequest"}`,
        );
      }
      expect(await readFile(server().configPath)).toEqual(before);
      expect(await read()).toEqual(defaults);
    });

    test('changes each file setting alone and keeps the others, in memory and in the file', async () => {
      const steps: [unknown, Record<string, unknown>][] = [
        [{ sync: { enabled: false } }, { sync: { enabled: false, time: '06:00' } }],
        [{ sync: { time: '07:30' } }, { sync: { enabled: false, time: '07:30' } }],
        [{ productId: 'ABC_123-x' }, { sync: { enabled: false, time: '07:30' }, productId: 'ABC_123-x' }],
        [{ registrationOpen: true }, { sync: { enabled: false, time: '07:30' }, productId: 'ABC_123-x', registrationOpen: true }],
        [
          { productId: null, sync: { enabled: true } },
          { sync: { enabled: true, time: '07:30' }, registrationOpen: true },
        ],
        [{}, { sync: { enabled: true, time: '07:30' }, registrationOpen: true }],
      ];
      for (const [body, expected] of steps) {
        expect((await put(body)).status).toBe(204);
        expect(await read()).toEqual({ ...defaults, ...expected });
        expect(parseConfigDocument(await readFile(server().configPath, 'utf8'))).toEqual(server().app.config.current());
      }
      expect(server().app.config.current()).toEqual({
        sync: { enabled: true, time: { hour: 7, minute: 30 } },
        productId: null,
        registrationOpen: true,
        oidc: null,
      });
      expect((await put({ sync: { enabled: true, time: '00:00' } })).status).toBe(204);
      expect(server().app.config.current().sync).toEqual({ enabled: true, time: { hour: 0, minute: 0 } });
    });

    test('a failed write answers settingsWriteFailed and changes nothing', async () => {
      const before = await readFile(server().configPath);
      failWrites = true;
      const response = await put({ registrationOpen: true, productId: 'WRITEFAIL1' });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'settingsWriteFailed' });
      expect(await readFile(server().configPath)).toEqual(before);
      expect(await read()).toEqual(defaults);
      expect(await options()).toEqual({ registration: false, oidc: null });
    });

    test('two changes sent at once both land', async () => {
      const [sync, registration] = await Promise.all([put({ sync: { time: '05:15' } }), put({ registrationOpen: true })]);
      expect([sync.status, registration.status]).toEqual([204, 204]);
      expect(await read()).toEqual({ ...defaults, registrationOpen: true, sync: { enabled: true, time: '05:15' } });
      expect(parseConfigDocument(await readFile(server().configPath, 'utf8'))).toEqual(server().app.config.current());
    });

    test('config subscribers see a sync change', async () => {
      const seen: AppConfig['sync'][] = [];
      const unsubscribe = server().app.config.subscribe((config) => {
        seen.push(config.sync);
      });
      try {
        expect((await put({ sync: { enabled: false, time: '21:45' } })).status).toBe(204);
        expect(seen).toEqual([{ enabled: false, time: { hour: 21, minute: 45 } }]);
      } finally {
        unsubscribe();
      }
    });

    test('without a public URL OIDC cannot be enabled', async () => {
      const response = await put({ oidc: oidcBody(provider) });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'publicUrlMissing' });
      expect((await server().app.appSettings.read()).oidc).toBeNull();
    });

    test('a bank run uses the product ID saved in the settings, without a new context', async () => {
      const { app } = server();
      const loginId = await storedLogin(app);
      await app.db
        .insert(depots)
        .values({ depotKey: 'wired-depot', bankCode: '50010517', depotNumber: '0000000045', loginId, createdAt: new Date() });
      expect(app.runner.start(loginId, 'listing')).toBe('started');
      await app.runner.settle(10_000);
      expect(bank.built()).toBe(0);
      expect(await lastResult(app, loginId)).toEqual({ result: 'bankAccessUnconfigured', reason: null });
      expect((await put({ productId: fakeIng.productId })).status).toBe(204);
      expect(app.runner.start(loginId, 'sync')).toBe('started');
      expect(app.runner.start(loginId, 'listing')).toBe('runInProgress');
      await app.runner.settle(10_000);
      expect(app.runner.running(loginId)).toBeUndefined();
      expect(bank.built()).toBe(1);
      expect(await lastResult(app, loginId)).toEqual({ result: 'failed', reason: 'transportFailed' });
    });
  });

  describe('OIDC with a public URL', () => {
    let gate = Promise.resolve();
    let entered = () => {};
    class GatedOidcClient extends OidcClient {
      override async discover(issuer: URL): Promise<OidcProvider | 'oidcDiscoveryFailed'> {
        entered();
        await gate;
        return super.discover(issuer);
      }
    }
    const server = sharedServer({ settings: { publicUrl }, oidcClient: new GatedOidcClient({ allowInsecureRequests: true }) });
    let cookie = '';

    beforeAll(async () => {
      cookie = await signedInAdmin(server());
    });

    beforeEach(async () => {
      gate = Promise.resolve();
      entered = () => {};
      expect(await server().app.config.update(() => defaultAppConfig)).toBe('saved');
    });

    const put = (body: unknown) => server().send('PUT', '/api/admin/settings', body, cookie);
    const read = async () => (await server().get('/api/admin/settings', cookie)).json();
    const options = async () => (await server().get('/api/auth/options')).json();

    test('reports the configured public URL', async () => {
      expect(await read()).toEqual({ ...defaults, publicUrl: 'https://finance.example.test' });
    });

    test('saves a discovered provider and never returns the secret', async () => {
      expect((await put({ oidc: oidcBody(provider) })).status).toBe(204);
      expect(await read()).toEqual({
        ...defaults,
        oidc: { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Company', clientSecretSet: true },
        publicUrl: 'https://finance.example.test',
      });
      expect(await options()).toEqual({ registration: false, oidc: { label: 'Company' } });
      for (const text of server().texts) expect(text).not.toContain(provider.clientSecret);
      const file = await readFile(server().configPath, 'utf8');
      expect(file).not.toContain(provider.clientSecret);
      const stored = server().app.config.current().oidc;
      if (stored === null) throw new Error('not stored');
      expect(file).toContain(`  clientSecret: ${Buffer.from(stored.clientSecretCiphertext).toString('base64')}\n`);
      expect(Buffer.from(stored.clientSecretCiphertext).includes(Buffer.from(provider.clientSecret))).toBe(false);
      expect(parseConfigDocument(file)).toEqual(server().app.config.current());
    });

    test('a config saved under another session key shows the secret as not set and hides OIDC', async () => {
      expect((await put({ oidc: oidcBody(provider) })).status).toBe(204);
      const parsed = parseConfigDocument(await readFile(server().configPath, 'utf8'));
      if ('kind' in parsed) throw new Error(parsed.kind);
      const config = parsed;
      await withServer(
        async (other) => {
          const otherCookie = await signedInAdmin(other);
          expect(await (await other.get('/api/admin/settings', otherCookie)).json()).toEqual({
            ...defaults,
            oidc: { issuer: config.oidc?.issuer, clientId: config.oidc?.clientId, label: 'Company', clientSecretSet: false },
            publicUrl: 'https://finance.example.test',
          });
          expect(await (await other.get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
        },
        { settings: { publicUrl }, config },
      );
    });

    test('reports a secret sealed under another key as not set', async () => {
      expect((await put({ oidc: oidcBody(provider) })).status).toBe(204);
      const foreign = await sealText(await newKey(), 'oidc-client-secret', provider.clientSecret);
      const changed = await server().app.config.update((current) =>
        current.oidc === null ? 'oidcMissing' : { ...current, oidc: { ...current.oidc, clientSecretCiphertext: foreign } },
      );
      expect(changed).toBe('saved');
      expect(await read()).toEqual({
        ...defaults,
        oidc: { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Company', clientSecretSet: false },
        publicUrl: 'https://finance.example.test',
      });
    });

    test('keeps the stored secret when an update omits it, together with the other changes, and requires one at first', async () => {
      const withoutSecret = { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Renamed' };
      const first = await put({ oidc: withoutSecret, registrationOpen: true });
      expect(first.status).toBe(400);
      expect(await first.json()).toEqual({ error: 'invalidRequest' });
      expect(await server().app.appSettings.read()).toEqual({ registrationOpen: false, oidc: null });
      expect((await put({ oidc: oidcBody(provider) })).status).toBe(204);
      const before = (await server().app.appSettings.read()).oidc?.clientSecretCiphertext;
      expect((await put({ oidc: withoutSecret, registrationOpen: true })).status).toBe(204);
      const after = await server().app.appSettings.read();
      expect(after.registrationOpen).toBe(true);
      expect(after.oidc?.label).toBe('Renamed');
      expect(after.oidc?.clientSecretCiphertext).toEqual(before ?? new Uint8Array([0]));
    });

    test('re-saving the same issuer spelled differently keeps the stored secret', async () => {
      const local = await startFakeOidcProvider({ hostname: 'localhost' });
      try {
        expect((await put({ oidc: oidcBody(local) })).status).toBe(204);
        const before = await server().app.appSettings.read();
        const port = local.issuer.port;
        for (const issuer of [`http://LOCALHOST:${port}/`, `http://localhost:${port}`, `HTTP://LocalHost:${port}`]) {
          expect((await put({ oidc: { issuer, clientId: local.clientId, label: 'Company' } })).status).toBe(204);
          expect(await server().app.appSettings.read()).toEqual(before);
        }
      } finally {
        local.stop();
      }
    });

    test('changing the issuer or client ID without a new secret refuses the whole change', async () => {
      expect((await put({ oidc: oidcBody(provider) })).status).toBe(204);
      const before = await server().app.appSettings.read();
      const other = await startFakeOidcProvider();
      try {
        const changes = [
          { issuer: other.issuer.href, clientId: provider.clientId, label: 'Company' },
          { issuer: provider.issuer.href, clientId: 'another-client', label: 'Company' },
        ];
        for (const oidc of changes) {
          const response = await put({ oidc, registrationOpen: true });
          expect(response.status).toBe(400);
          expect(await response.json()).toEqual({ error: 'invalidRequest' });
          expect(await server().app.appSettings.read()).toEqual(before);
        }
      } finally {
        other.stop();
      }
    });

    test('a label with a lone surrogate is refused and the file is unchanged', async () => {
      const before = await readFile(server().configPath);
      const response = await put({ oidc: oidcBody(provider, { label: 'x\ud800y' }) });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalidRequest' });
      expect(await readFile(server().configPath)).toEqual(before);
      expect(server().app.config.current().oidc).toBeNull();
    });

    test('an unreachable issuer answers oidcDiscoveryFailed and stores nothing', async () => {
      const response = await put({ registrationOpen: true, oidc: oidcBody(provider, { issuer: 'http://127.0.0.1:1/' }) });
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'oidcDiscoveryFailed' });
      expect(await server().app.appSettings.read()).toEqual({ registrationOpen: false, oidc: null });
    });

    test('keeping the secret is refused and nothing is written when another change moved the issuer meanwhile', async () => {
      const other = await startFakeOidcProvider();
      try {
        expect((await put({ oidc: oidcBody(provider) })).status).toBe(204);
        let open = () => {};
        gate = new Promise<void>((resolve) => {
          open = resolve;
        });
        const discovering = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const pending = put({ oidc: { issuer: provider.issuer.href, clientId: provider.clientId, label: 'Renamed' } });
        await discovering;
        const clientSecretCiphertext = await sealText(server().app.sessionKey, 'oidc-client-secret', other.clientSecret);
        const moved = { issuer: other.issuer.href, clientId: provider.clientId, clientSecretCiphertext, label: 'Moved' };
        expect(await server().app.config.update((current) => ({ ...current, oidc: moved }))).toBe('saved');
        const before = await readFile(server().configPath);
        open();
        const response = await pending;
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalidRequest' });
        expect(await readFile(server().configPath)).toEqual(before);
        expect(server().app.config.current().oidc).toEqual(moved);
      } finally {
        other.stop();
      }
    });

    test('null disables OIDC', async () => {
      expect((await put({ oidc: oidcBody(provider) })).status).toBe(204);
      expect((await put({ oidc: null, registrationOpen: true })).status).toBe(204);
      expect(await read()).toMatchObject({ oidc: null, registrationOpen: true });
      expect(await options()).toEqual({ registration: true, oidc: null });
    });
  });
});

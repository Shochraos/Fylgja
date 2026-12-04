import { expect, test } from 'bun:test';
import type { AppSettings, OidcSettings, SettingsStore } from '../src/auth/auth-store';
import type { OidcProvider } from '../src/auth/oidc-client';
import { type OidcSaveDeps, oidcRedirectUri, openClientSecret, parseOidcUpdate, saveOidcSettings } from '../src/auth/oidc-settings';
import { openText, sealText } from '../src/crypto/sealed-text';
import { newKey } from './fixtures/postgres-store';

const now = new Date('2026-12-04T10:00:00.000Z');
const publicUrl = new URL('https://finance.example.test');
const issuer = new URL('https://id.example.test/realms/home');
const provider = { issuer: issuer.href, server: { issuer: issuer.href } } as OidcProvider;

class MemorySettings implements SettingsStore {
  current: AppSettings = { registrationOpen: false, oidc: null };
  writes = 0;

  async read(): Promise<AppSettings> {
    return this.current;
  }

  async setRegistrationOpen(open: boolean): Promise<void> {
    this.current = { ...this.current, registrationOpen: open };
  }

  async setOidc(oidc: OidcSettings | null): Promise<void> {
    this.writes += 1;
    this.current = { ...this.current, oidc };
  }
}

async function deps(overrides: Partial<OidcSaveDeps> = {}): Promise<OidcSaveDeps & { settings: MemorySettings }> {
  return {
    settings: new MemorySettings(),
    discover: async () => provider,
    sessionKey: await newKey(),
    publicUrl,
    now,
    ...overrides,
  } as OidcSaveDeps & { settings: MemorySettings };
}

test('parseOidcUpdate accepts a complete configuration and null', () => {
  expect(parseOidcUpdate(null)).toBeNull();
  expect(parseOidcUpdate({ issuer: ' https://id.example.test ', clientId: ' app ', clientSecret: ' s ', label: ' Company ' })).toEqual({
    issuer: new URL('https://id.example.test/'),
    clientId: 'app',
    clientSecret: ' s ',
    label: 'Company',
  });
  expect(parseOidcUpdate({ issuer: 'https://id.example.test', clientId: 'app', label: 'Company' })).toEqual({
    issuer: new URL('https://id.example.test/'),
    clientId: 'app',
    label: 'Company',
  });
});

test('parseOidcUpdate accepts plain HTTP only for loopback issuers', () => {
  const body = { clientId: 'app', label: 'Company' };
  expect(parseOidcUpdate({ ...body, issuer: 'http://127.0.0.1:8081' })).toEqual({ ...body, issuer: new URL('http://127.0.0.1:8081/') });
  expect(parseOidcUpdate({ ...body, issuer: 'http://localhost:8081/realm' })).toEqual({
    ...body,
    issuer: new URL('http://localhost:8081/realm'),
  });
  expect(parseOidcUpdate({ ...body, issuer: 'http://id.example.test' })).toBe('invalidRequest');
  expect(parseOidcUpdate({ ...body, issuer: 'http://10.0.0.1' })).toBe('invalidRequest');
});

test('parseOidcUpdate refuses malformed configurations', () => {
  const valid = { issuer: 'https://id.example.test', clientId: 'app', clientSecret: 'secret', label: 'Company' };
  for (const value of [
    undefined,
    'x',
    [],
    { ...valid, extra: 1 },
    { ...valid, issuer: 'not a url' },
    { ...valid, issuer: 'ftp://id.example.test' },
    { ...valid, issuer: 'https://user:pw@id.example.test' },
    { ...valid, issuer: 'https://id.example.test/?a=1' },
    { ...valid, issuer: 'https://id.example.test/#x' },
    { ...valid, clientId: '' },
    { ...valid, clientId: 'x'.repeat(256) },
    { ...valid, label: '  ' },
    { ...valid, label: 'x'.repeat(101) },
    { ...valid, clientSecret: '' },
    { ...valid, clientSecret: 7 },
    { ...valid, clientSecret: 'x'.repeat(1025) },
  ]) {
    expect(parseOidcUpdate(value)).toBe('invalidRequest');
  }
});

test('builds the redirect URI from the public URL origin', () => {
  expect(oidcRedirectUri(publicUrl)).toBe('https://finance.example.test/api/auth/oidc/callback');
});

test('saves a configuration with the secret sealed under its own associated data', async () => {
  const d = await deps();
  const update = { issuer, clientId: 'app', clientSecret: 'top-secret', label: 'Company' };
  expect(await saveOidcSettings(d, update)).toBe('saved');
  const stored = d.settings.current.oidc;
  if (stored === null) throw new Error('not stored');
  expect(stored).toMatchObject({ issuer: issuer.href, clientId: 'app', label: 'Company' });
  expect(Buffer.from(stored.clientSecretCiphertext).includes(Buffer.from('top-secret'))).toBe(false);
  expect(await openClientSecret(d.sessionKey, stored)).toBe('top-secret');
  expect((await openText(d.sessionKey, 'another-purpose', stored.clientSecretCiphertext)).kind).toBe('undecryptable');
  expect(await openClientSecret(await newKey(), stored)).toBeUndefined();
});

test('keeps the stored secret when the update omits it, and requires one when none is stored', async () => {
  const d = await deps();
  expect(await saveOidcSettings(d, { issuer, clientId: 'app', label: 'Company' })).toBe('invalidRequest');
  expect(d.settings.writes).toBe(0);
  const sealed = await sealText(d.sessionKey, 'oidc-client-secret', 'kept');
  d.settings.current = {
    registrationOpen: false,
    oidc: { issuer: issuer.href, clientId: 'old', clientSecretCiphertext: sealed, label: 'Old' },
  };
  expect(await saveOidcSettings(d, { issuer, clientId: 'old', label: 'New' })).toBe('saved');
  expect(d.settings.current.oidc).toEqual({ issuer: issuer.href, clientId: 'old', clientSecretCiphertext: sealed, label: 'New' });
});

test('requires the secret again when the stored one does not open with the current key', async () => {
  const d = await deps();
  const foreign = await sealText(await newKey(), 'oidc-client-secret', 'sealed elsewhere');
  const unknownFormat = Uint8Array.of(2, ...foreign.slice(1));
  for (const clientSecretCiphertext of [foreign, unknownFormat]) {
    const stored = { issuer: issuer.href, clientId: 'app', clientSecretCiphertext, label: 'Old' };
    d.settings.current = { registrationOpen: false, oidc: stored };
    expect(await saveOidcSettings(d, { issuer, clientId: 'app', label: 'New' })).toBe('invalidRequest');
    expect(d.settings.writes).toBe(0);
    expect(d.settings.current.oidc).toEqual(stored);
  }
  expect(await saveOidcSettings(d, { issuer, clientId: 'app', clientSecret: 'fresh', label: 'New' })).toBe('saved');
  const saved = d.settings.current.oidc;
  if (saved === null) throw new Error('not saved');
  expect(await openClientSecret(d.sessionKey, saved)).toBe('fresh');
});

test('requires the secret again when the issuer or client changes', async () => {
  const d = await deps();
  const sealed = await sealText(d.sessionKey, 'oidc-client-secret', 'kept');
  const stored = { issuer: issuer.href, clientId: 'old', clientSecretCiphertext: sealed, label: 'Old' };
  d.settings.current = { registrationOpen: false, oidc: stored };
  const otherIssuer = new URL('https://other.example.test/');
  expect(await saveOidcSettings(d, { issuer: otherIssuer, clientId: 'old', label: 'Old' })).toBe('invalidRequest');
  expect(await saveOidcSettings(d, { issuer, clientId: 'new', label: 'Old' })).toBe('invalidRequest');
  expect(d.settings.writes).toBe(0);
  expect(d.settings.current.oidc).toEqual(stored);
  expect(await saveOidcSettings(d, { issuer: otherIssuer, clientId: 'new', clientSecret: 'fresh', label: 'New' })).toBe('saved');
  const saved = d.settings.current.oidc;
  if (saved === null) throw new Error('not saved');
  expect(await openClientSecret(d.sessionKey, saved)).toBe('fresh');
});

test('refuses without a public URL and saves nothing', async () => {
  const d = await deps({ publicUrl: undefined });
  expect(await saveOidcSettings(d, { issuer, clientId: 'app', clientSecret: 's', label: 'Company' })).toBe('publicUrlMissing');
  expect(d.settings.writes).toBe(0);
});

test('saves nothing when discovery fails', async () => {
  const seen: string[] = [];
  const d = await deps({
    discover: async (url) => {
      seen.push(url.href);
      return 'oidcDiscoveryFailed';
    },
  });
  expect(await saveOidcSettings(d, { issuer, clientId: 'app', clientSecret: 's', label: 'Company' })).toBe('oidcDiscoveryFailed');
  expect(seen).toEqual([issuer.href]);
  expect(d.settings.writes).toBe(0);
});

test('null disables OIDC even without a public URL', async () => {
  const d = await deps({ publicUrl: undefined });
  d.settings.current = {
    registrationOpen: true,
    oidc: { issuer: issuer.href, clientId: 'a', clientSecretCiphertext: new Uint8Array([1]), label: 'L' },
  };
  expect(await saveOidcSettings(d, null)).toBe('saved');
  expect(d.settings.current).toEqual({ registrationOpen: true, oidc: null });
});

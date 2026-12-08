import { expect, test } from 'bun:test';
import { readServerSettings } from '../../src/http/server-settings';
import { testSessionPassphrase } from '../fixtures/session-passphrase';

const base = {
  DATABASE_PASSWORD: 'fixture database password',
  FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
};

async function settingsFor(extra: Record<string, string>) {
  return readServerSettings({ ...base, ...extra });
}

test('reads the defaults with only the store settings', async () => {
  const settings = await readServerSettings(base);
  if (typeof settings === 'string') throw new Error(settings);
  expect(settings.database).toEqual({ host: 'postgres', port: 5432, name: 'finance', user: 'finance', password: base.DATABASE_PASSWORD });
  expect(settings.publicUrl).toBeUndefined();
  expect(settings.trustedProxies).toEqual([]);
  expect(settings.configPath).toBe('/config/config.yaml');
  expect(Object.keys(settings).sort()).toEqual(['configPath', 'database', 'publicUrl', 'sessionKey', 'trustedProxies']);
});

test('reads the config path from FINANCE_TRACKER_CONFIG_FILE', async () => {
  const settings = await settingsFor({ FINANCE_TRACKER_CONFIG_FILE: '/srv/ft/config.yaml' });
  if (typeof settings === 'string') throw new Error(settings);
  expect(settings.configPath).toBe('/srv/ft/config.yaml');
});

test('ignores the removed port, sync time and product ID variables', async () => {
  const plain = await readServerSettings(base);
  const withOld = await settingsFor({
    FINANCE_TRACKER_PORT: '1',
    FINANCE_TRACKER_SYNC_TIME: 'garbage',
    FINANCE_TRACKER_PRODUCT_ID: 'bad!',
  });
  if (typeof plain === 'string' || typeof withOld === 'string') throw new Error('settings refused');
  expect({ ...withOld, sessionKey: null }).toEqual({ ...plain, sessionKey: null });
});

test('passes store settings problems through', async () => {
  expect(await readServerSettings({})).toBe('databasePasswordMissing');
  expect(await readServerSettings({ ...base, DATABASE_PORT: '0' })).toBe('databasePortInvalid');
  expect(await readServerSettings({ ...base, DATABASE_USER: 'fin\tance' })).toBe('databaseSettingInvalid');
  expect(await readServerSettings({ DATABASE_PASSWORD: base.DATABASE_PASSWORD })).toBe('sessionKeyMissing');
});

test('treats empty optional values as unset', async () => {
  const settings = await settingsFor({
    FINANCE_TRACKER_PUBLIC_URL: '',
    FINANCE_TRACKER_TRUSTED_PROXY: '',
    FINANCE_TRACKER_CONFIG_FILE: '',
  });
  if (typeof settings === 'string') throw new Error(settings);
  expect(settings.publicUrl).toBeUndefined();
  expect(settings.trustedProxies).toEqual([]);
  expect(settings.configPath).toBe('/config/config.yaml');
});

test('accepts an https origin and a local http origin', async () => {
  for (const [value, origin] of [
    ['https://money.example.org', 'https://money.example.org'],
    ['https://money.example.org/', 'https://money.example.org'],
    ['https://money.example.org:8443', 'https://money.example.org:8443'],
    ['http://localhost:8080', 'http://localhost:8080'],
    ['http://127.0.0.1:3000/', 'http://127.0.0.1:3000'],
  ] as const) {
    const settings = await settingsFor({ FINANCE_TRACKER_PUBLIC_URL: value });
    if (typeof settings === 'string') throw new Error(`${value}: ${settings}`);
    expect(settings.publicUrl?.origin).toBe(origin);
  }
});

test('refuses a public URL that is not a bare https origin', async () => {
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
    expect(await settingsFor({ FINANCE_TRACKER_PUBLIC_URL: value })).toBe('publicUrlInvalid');
  }
});

test('reads trusted proxies as addresses and CIDRs', async () => {
  const settings = await settingsFor({ FINANCE_TRACKER_TRUSTED_PROXY: '172.18.0.0/16, 10.0.0.1,fd00::/8, ::1' });
  if (typeof settings === 'string') throw new Error(settings);
  expect(settings.trustedProxies).toHaveLength(4);
});

test('refuses invalid trusted proxies', async () => {
  for (const value of ['172.18.0.0/33', 'proxy', '10.0.0.1,,10.0.0.2', '10.0.0.256', 'fd00::/129', '10.0.0.1/']) {
    expect(await settingsFor({ FINANCE_TRACKER_TRUSTED_PROXY: value })).toBe('trustedProxyInvalid');
  }
});

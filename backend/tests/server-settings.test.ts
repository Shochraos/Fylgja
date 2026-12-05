import { expect, test } from 'bun:test';
import { readServerSettings } from '../src/http/server-settings';
import { testSessionPassphrase } from './fixtures/session-passphrase';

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
  expect(settings.port).toBe(8080);
  expect(settings.productId).toBeUndefined();
  expect(settings.syncTime).toEqual({ hour: 6, minute: 0 });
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
    FINANCE_TRACKER_PORT: '',
    FINANCE_TRACKER_PRODUCT_ID: '',
    FINANCE_TRACKER_SYNC_TIME: '',
  });
  if (typeof settings === 'string') throw new Error(settings);
  expect(settings.productId).toBeUndefined();
  expect(settings.publicUrl).toBeUndefined();
  expect(settings.trustedProxies).toEqual([]);
  expect(settings.port).toBe(8080);
  expect(settings.syncTime).toEqual({ hour: 6, minute: 0 });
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

test('reads FINANCE_TRACKER_PORT and ignores PORT', async () => {
  const settings = await settingsFor({ FINANCE_TRACKER_PORT: '9000', PORT: '1234' });
  if (typeof settings === 'string') throw new Error(settings);
  expect(settings.port).toBe(9000);
  const fallback = await settingsFor({ PORT: '1234' });
  if (typeof fallback === 'string') throw new Error(fallback);
  expect(fallback.port).toBe(8080);
});

test('refuses ports outside 1 to 65535', async () => {
  for (const value of ['0', '65536', '-1', '80a', '8080.5', ' 80']) {
    expect(await settingsFor({ FINANCE_TRACKER_PORT: value })).toBe('portInvalid');
  }
});

test('reads FINANCE_TRACKER_PRODUCT_ID like the live check', async () => {
  for (const value of ['SYNTHETIC-ING-PRODUCT', 'a', 'A_b-9', 'x'.repeat(25)]) {
    const settings = await settingsFor({ FINANCE_TRACKER_PRODUCT_ID: value });
    if (typeof settings === 'string') throw new Error(`${value}: ${settings}`);
    expect(settings.productId).toBe(value);
  }
});

test('refuses an invalid product ID', async () => {
  for (const value of ['x'.repeat(26), 'with space', 'dot.ted', 'ümlaut', ' lead', 'semi;colon']) {
    expect(await settingsFor({ FINANCE_TRACKER_PRODUCT_ID: value })).toBe('productIdInvalid');
  }
});

test('reads FINANCE_TRACKER_SYNC_TIME as a 24-hour wall time', async () => {
  for (const [value, time] of [
    ['00:00', { hour: 0, minute: 0 }],
    ['06:30', { hour: 6, minute: 30 }],
    ['23:59', { hour: 23, minute: 59 }],
  ] as const) {
    const settings = await settingsFor({ FINANCE_TRACKER_SYNC_TIME: value });
    if (typeof settings === 'string') throw new Error(`${value}: ${settings}`);
    expect(settings.syncTime).toEqual(time);
  }
});

test('leaves the sync time out when FINANCE_TRACKER_SYNC_TIME is off', async () => {
  const settings = await settingsFor({ FINANCE_TRACKER_SYNC_TIME: 'off' });
  if (typeof settings === 'string') throw new Error(settings);
  expect(settings.syncTime).toBeUndefined();
  expect('syncTime' in settings).toBe(false);
});

test('refuses an invalid sync time', async () => {
  for (const value of ['6:00', '24:00', '06:60', '0600', ' 06:00', '06:00 ', 'OFF', 'Off', 'never', '06:00:00', '-1:00']) {
    expect(await settingsFor({ FINANCE_TRACKER_SYNC_TIME: value })).toBe('syncTimeInvalid');
  }
});

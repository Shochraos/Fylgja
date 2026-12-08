import { expect, test } from 'bun:test';
import type { OidcSettings } from '../../src/auth/auth-store';
import { type AppConfig, defaultAppConfig } from '../../src/config/app-config';
import { changedConfig } from '../../src/config/settings-change';
import { sealText } from '../../src/crypto/sealed-text';
import { newKey } from '../fixtures/postgres-store';

const issuer = 'https://id.example.test/';

async function storedOidc(sessionKey: CryptoKey): Promise<OidcSettings> {
  const clientSecretCiphertext = await sealText(sessionKey, 'oidc-client-secret', 'kept');
  return { issuer, clientId: 'app', clientSecretCiphertext, label: 'Old' };
}

test('an empty change keeps the config', async () => {
  expect(await changedConfig(await newKey(), defaultAppConfig, {})).toEqual(defaultAppConfig);
});

test('changes each part alone', async () => {
  const sessionKey = await newKey();
  const oidc = await storedOidc(sessionKey);
  expect(await changedConfig(sessionKey, defaultAppConfig, { registrationOpen: true })).toEqual({
    ...defaultAppConfig,
    registrationOpen: true,
  });
  expect(await changedConfig(sessionKey, defaultAppConfig, { productId: 'CHANGEPART1' })).toEqual({
    ...defaultAppConfig,
    productId: 'CHANGEPART1',
  });
  expect(await changedConfig(sessionKey, { ...defaultAppConfig, productId: 'CHANGEPART1' }, { productId: null })).toEqual(defaultAppConfig);
  expect(await changedConfig(sessionKey, defaultAppConfig, { oidc: { kind: 'set', oidc } })).toEqual({ ...defaultAppConfig, oidc });
  expect(await changedConfig(sessionKey, { ...defaultAppConfig, oidc }, { oidc: { kind: 'clear' } })).toEqual(defaultAppConfig);
});

test('a sync change keeps the part it does not name', async () => {
  const sessionKey = await newKey();
  expect(await changedConfig(sessionKey, defaultAppConfig, { sync: { time: { hour: 7, minute: 30 } } })).toEqual({
    ...defaultAppConfig,
    sync: { enabled: true, time: { hour: 7, minute: 30 } },
  });
  expect(await changedConfig(sessionKey, defaultAppConfig, { sync: { enabled: false } })).toEqual({
    ...defaultAppConfig,
    sync: { enabled: false, time: { hour: 6, minute: 0 } },
  });
});

test('keeps the stored secret only for the same provider, and then refuses the whole change', async () => {
  const sessionKey = await newKey();
  const oidc = await storedOidc(sessionKey);
  const current: AppConfig = { ...defaultAppConfig, oidc };
  const keep = { kind: 'keepSecret', issuer, clientId: 'app', label: 'New' } as const;
  expect(await changedConfig(sessionKey, current, { oidc: keep, registrationOpen: true })).toEqual({
    ...current,
    registrationOpen: true,
    oidc: { ...oidc, label: 'New' },
  });
  const moved = { ...keep, issuer: 'https://other.example.test/' };
  expect(await changedConfig(sessionKey, current, { oidc: moved, registrationOpen: true })).toBe('invalidRequest');
  expect(await changedConfig(sessionKey, defaultAppConfig, { oidc: keep })).toBe('invalidRequest');
});

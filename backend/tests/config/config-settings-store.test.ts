import { expect, test } from 'bun:test';
import { ConfigSettingsStore } from '../../src/config/config-settings-store';
import { newConfigStore } from '../fixtures/config-store';

const oidc = {
  issuer: 'https://id.example.test/',
  clientId: 'app',
  clientSecretCiphertext: new Uint8Array(40).fill(7),
  label: 'Company',
};

test('reads registration and OIDC from the config store', async () => {
  const config = await newConfigStore();
  const settings = new ConfigSettingsStore(config);
  expect(await settings.read()).toEqual({ registrationOpen: false, oidc: null });
  expect(await config.update((current) => ({ ...current, registrationOpen: true, oidc }))).toBe('saved');
  expect(await settings.read()).toEqual({ registrationOpen: true, oidc });
});

test('reads only registration and OIDC', async () => {
  const settings = new ConfigSettingsStore(await newConfigStore({ productId: 'SETTINGSREAD1' }));
  expect(Object.keys(await settings.read()).sort()).toEqual(['oidc', 'registrationOpen']);
});

test('offers no write', () => {
  const settings = new ConfigSettingsStore({} as never);
  expect('setRegistrationOpen' in settings).toBe(false);
  expect('setOidc' in settings).toBe(false);
});

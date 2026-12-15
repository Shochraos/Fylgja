import { expect, test } from 'bun:test';
import { type AppConfig, defaultAppConfig } from '../../src/config/app-config';
import { parseConfigDocument } from '../../src/config/config-document';
import { ConfigSettingsStore } from '../../src/config/config-settings-store';
import { ConfigStore } from '../../src/config/config-store';
import { newConfigStore } from '../fixtures/config-store';

const configPath = '/nowhere/config.yaml';

const oidc = {
  issuer: 'https://id.example.test/',
  clientId: 'app',
  clientSecretCiphertext: new Uint8Array(40).fill(7),
  label: 'Company',
};

function recordingWriter() {
  const writes: { path: string; text: string }[] = [];
  const write = async (path: string, text: string): Promise<'written'> => {
    writes.push({ path, text });
    return 'written';
  };
  return { writes, write };
}

test('starts with the initial config, then saves a change as canonical text and swaps the current config', async () => {
  const { writes, write } = recordingWriter();
  const store = new ConfigStore(configPath, defaultAppConfig, write);
  expect(store.current()).toEqual(defaultAppConfig);
  expect(await store.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
  expect(store.current().registrationOpen).toBe(true);
  expect(writes).toHaveLength(1);
  expect(writes[0]?.path).toBe(configPath);
  expect(parseConfigDocument(writes[0]?.text ?? '')).toEqual(store.current());
});

test('runs concurrent updates one at a time in call order', async () => {
  const { writes, write } = recordingWriter();
  const store = new ConfigStore(configPath, defaultAppConfig, write);
  const seen: AppConfig[] = [];
  const first = store.update(async (current) => {
    seen.push(current);
    await Bun.sleep(20);
    return { ...current, productId: 'first' };
  });
  const second = store.update((current) => {
    seen.push(current);
    return { ...current, registrationOpen: true };
  });
  expect(await Promise.all([first, second])).toEqual(['saved', 'saved']);
  expect(seen[0]?.productId).toBeNull();
  expect(seen[1]?.productId).toBe('first');
  expect(store.current()).toEqual({ ...defaultAppConfig, productId: 'first', registrationOpen: true });
  expect(writes).toHaveLength(2);
});

test('a refused change, a failed write and a config that does not survive a round trip keep the config and notify nobody', async () => {
  const { writes, write } = recordingWriter();
  const store = new ConfigStore(configPath, defaultAppConfig, write);
  const notified: AppConfig[] = [];
  store.subscribe((config) => notified.push(config));
  expect(await store.update(() => 'invalidRequest' as const)).toBe('invalidRequest');
  const changes: ((current: AppConfig) => AppConfig)[] = [
    (current) => ({ ...current, productId: 'bad!' }),
    (current) => ({
      ...current,
      oidc: { issuer: 'ftp://id.example.test/', clientId: 'app', label: 'Company', clientSecretCiphertext: new Uint8Array(40).fill(1) },
    }),
  ];
  for (const change of changes) expect(await store.update(change)).toBe('settingsWriteFailed');
  expect(writes).toEqual([]);
  const unwritable = new ConfigStore(configPath, defaultAppConfig, async () => 'configUnwritable');
  unwritable.subscribe((config) => notified.push(config));
  expect(await unwritable.update((current) => ({ ...current, registrationOpen: true }))).toBe('settingsWriteFailed');
  expect(notified).toEqual([]);
  expect(store.current()).toEqual(defaultAppConfig);
  expect(unwritable.current()).toEqual(defaultAppConfig);
});

test('a failed update does not block the next one', async () => {
  let fail = true;
  const store = new ConfigStore(configPath, defaultAppConfig, async () => {
    const result = fail ? 'configUnwritable' : 'written';
    fail = false;
    return result;
  });
  const failing = store.update((current) => ({ ...current, productId: 'lost' }));
  const throwing = store.update(() => {
    throw new Error('change failed');
  });
  const saving = store.update((current) => ({ ...current, registrationOpen: true }));
  expect(await failing).toBe('settingsWriteFailed');
  await expect(throwing).rejects.toThrow('change failed');
  expect(await saving).toBe('saved');
  expect(store.current()).toEqual({ ...defaultAppConfig, registrationOpen: true });
});

test('notifies each listener once per save with the new config until it unsubscribes', async () => {
  const store = new ConfigStore(configPath, defaultAppConfig, recordingWriter().write);
  const notified: AppConfig[] = [];
  const unsubscribed: AppConfig[] = [];
  store.subscribe((config) => notified.push(config));
  store.subscribe((config) => unsubscribed.push(config))();
  await store.update((current) => ({ ...current, registrationOpen: true }));
  await store.update((current) => ({ ...current, productId: 'next' }));
  expect(notified).toEqual([
    { ...defaultAppConfig, registrationOpen: true },
    { ...defaultAppConfig, registrationOpen: true, productId: 'next' },
  ]);
  expect(unsubscribed).toEqual([]);
});

test('a throwing or rejecting listener does not affect the save or other listeners', async () => {
  const store = new ConfigStore(configPath, defaultAppConfig, recordingWriter().write);
  const unhandled: unknown[] = [];
  const recordUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', recordUnhandled);
  try {
    const notified: AppConfig[] = [];
    store.subscribe(() => {
      throw new Error('listener failed');
    });
    store.subscribe(async () => {
      throw new Error('x');
    });
    store.subscribe((config) => notified.push(config));
    expect(await store.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
    await Bun.sleep(10);
    expect(notified).toHaveLength(1);
    expect(store.current().registrationOpen).toBe(true);
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', recordUnhandled);
  }
});

test('the settings store reads only registration and OIDC from the config and offers no write', async () => {
  const config = await newConfigStore({ productId: 'SETTINGSREAD1' });
  const settings = new ConfigSettingsStore(config);
  expect(await settings.read()).toEqual({ registrationOpen: false, oidc: null });
  expect(await config.update((current) => ({ ...current, registrationOpen: true, oidc }))).toBe('saved');
  expect(await settings.read()).toEqual({ registrationOpen: true, oidc });
  expect('setRegistrationOpen' in settings).toBe(false);
  expect('setOidc' in settings).toBe(false);
});

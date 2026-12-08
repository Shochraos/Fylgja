import { expect, test } from 'bun:test';
import { type AppConfig, defaultAppConfig } from '../../src/config/app-config';
import { parseConfigDocument } from '../../src/config/config-document';
import { ConfigStore } from '../../src/config/config-store';

const configPath = '/nowhere/config.yaml';

function recordingWriter() {
  const writes: { path: string; text: string }[] = [];
  const write = async (path: string, text: string): Promise<'written'> => {
    writes.push({ path, text });
    return 'written';
  };
  return { writes, write };
}

test('starts with the initial config', () => {
  const store = new ConfigStore(configPath, defaultAppConfig, recordingWriter().write);
  expect(store.current()).toEqual(defaultAppConfig);
});

test('saves a change, writes the canonical text and swaps the current config', async () => {
  const { writes, write } = recordingWriter();
  const store = new ConfigStore(configPath, defaultAppConfig, write);
  const result = await store.update((current) => ({ ...current, registrationOpen: true }));
  expect(result).toBe('saved');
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

test('a change that returns a reason writes nothing', async () => {
  const { writes, write } = recordingWriter();
  const store = new ConfigStore(configPath, defaultAppConfig, write);
  const notified: AppConfig[] = [];
  store.subscribe((config) => notified.push(config));
  expect(await store.update(() => 'invalidRequest' as const)).toBe('invalidRequest');
  expect(writes).toEqual([]);
  expect(notified).toEqual([]);
  expect(store.current()).toEqual(defaultAppConfig);
});

test('a failed write keeps the current config and notifies nobody', async () => {
  const store = new ConfigStore(configPath, defaultAppConfig, async () => 'configUnwritable');
  const notified: AppConfig[] = [];
  store.subscribe((config) => notified.push(config));
  expect(await store.update((current) => ({ ...current, registrationOpen: true }))).toBe('settingsWriteFailed');
  expect(store.current()).toEqual(defaultAppConfig);
  expect(notified).toEqual([]);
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

test('notifies each listener once per save with the new config', async () => {
  const store = new ConfigStore(configPath, defaultAppConfig, recordingWriter().write);
  const notified: AppConfig[] = [];
  store.subscribe((config) => notified.push(config));
  await store.update((current) => ({ ...current, registrationOpen: true }));
  await store.update((current) => ({ ...current, productId: 'next' }));
  expect(notified).toEqual([
    { ...defaultAppConfig, registrationOpen: true },
    { ...defaultAppConfig, registrationOpen: true, productId: 'next' },
  ]);
});

test('a throwing listener does not affect the save or other listeners', async () => {
  const store = new ConfigStore(configPath, defaultAppConfig, recordingWriter().write);
  const notified: AppConfig[] = [];
  store.subscribe(() => {
    throw new Error('listener failed');
  });
  store.subscribe((config) => notified.push(config));
  expect(await store.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
  expect(notified).toHaveLength(1);
  expect(store.current().registrationOpen).toBe(true);
});

test('an unsubscribed listener is not notified', async () => {
  const store = new ConfigStore(configPath, defaultAppConfig, recordingWriter().write);
  const notified: AppConfig[] = [];
  const unsubscribe = store.subscribe((config) => notified.push(config));
  unsubscribe();
  await store.update((current) => ({ ...current, registrationOpen: true }));
  expect(notified).toEqual([]);
});

test('an async listener that rejects does not affect the save or other listeners', async () => {
  const store = new ConfigStore(configPath, defaultAppConfig, recordingWriter().write);
  const unhandled: unknown[] = [];
  const recordUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', recordUnhandled);
  try {
    const notified: AppConfig[] = [];
    store.subscribe(async () => {
      throw new Error('x');
    });
    store.subscribe((config) => notified.push(config));
    expect(await store.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
    await Bun.sleep(10);
    expect(notified).toHaveLength(1);
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', recordUnhandled);
  }
});

test('a config that does not survive a round trip writes nothing', async () => {
  const { writes, write } = recordingWriter();
  const store = new ConfigStore(configPath, defaultAppConfig, write);
  const notified: AppConfig[] = [];
  store.subscribe((config) => notified.push(config));
  const changes: ((current: AppConfig) => AppConfig)[] = [
    (current) => ({ ...current, productId: 'bad!' }),
    (current) => ({ ...current, sync: { enabled: true, time: { hour: 25, minute: 0 } } }),
    (current) => ({ ...current, sync: { enabled: true, time: { hour: 6.5, minute: 0 } } }),
  ];
  for (const change of changes) expect(await store.update(change)).toBe('settingsWriteFailed');
  expect(writes).toEqual([]);
  expect(notified).toEqual([]);
  expect(store.current()).toEqual(defaultAppConfig);
});

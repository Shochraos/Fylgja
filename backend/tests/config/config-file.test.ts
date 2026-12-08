import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AppConfig, defaultAppConfig } from '../../src/config/app-config';
import { serializeConfigDocument } from '../../src/config/config-document';
import { maxConfigBytes, writeConfigText } from '../../src/config/config-file';
import { loadAppConfig } from '../../src/config/config-loader';
import { configProblemMessage } from '../../src/config/config-messages';
import { ConfigStore } from '../../src/config/config-store';

let folder: string;
let configPath: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ft-config-file-'));
  configPath = join(folder, 'config.yaml');
});

afterEach(async () => {
  await chmod(folder, 0o700);
  await rm(folder, { recursive: true, force: true });
});

const unreadable = 'Could not read config.yaml. It must be a regular UTF-8 file of at most 64 KiB that the app can read.';
const unwritable = 'Could not create config.yaml. The app needs write access to its directory.';
const opened: AppConfig = { ...defaultAppConfig, registrationOpen: true };

async function temporaryFiles(directory: string): Promise<string[]> {
  return (await readdir(directory)).filter((name) => name.endsWith('.tmp'));
}

async function expectRefused(path: string, mode: 'createDefault' | 'readOnly', message: string): Promise<void> {
  const result = await loadAppConfig(path, mode);
  if (!('kind' in result) || result.kind === 'configMissing') throw new Error('config loaded or missing');
  expect(configProblemMessage(result)).toBe(message);
}

test('the first start creates the canonical default file with mode 0600 and no temporary file left', async () => {
  expect(await loadAppConfig(configPath, 'createDefault')).toEqual(defaultAppConfig);
  expect(await readFile(configPath, 'utf8')).toBe(serializeConfigDocument(defaultAppConfig));
  expect((await stat(configPath)).mode & 0o777).toBe(0o600);
  expect(await temporaryFiles(folder)).toEqual([]);
  expect(await loadAppConfig(configPath, 'createDefault')).toEqual(defaultAppConfig);
});

test('read-only mode reports a missing file without creating it', async () => {
  expect(await loadAppConfig(configPath, 'readOnly')).toEqual({ kind: 'configMissing' });
  expect(await readdir(folder)).toEqual([]);
});

test('reads an existing UTF-8 file in both modes and ignores a stale temporary file beside it', async () => {
  await writeFile(configPath, `${serializeConfigDocument(opened)}# Grüße 𝄞\n`);
  await writeFile(join(folder, 'config.yaml.0123456789abcdef.tmp'), 'half');
  for (const mode of ['createDefault', 'readOnly'] as const) expect(await loadAppConfig(configPath, mode)).toEqual(opened);
});

test('reads a file of exactly 64 KiB and refuses one byte more with the unreadable message', async () => {
  const text = serializeConfigDocument(opened);
  const padded = `${text}#${'x'.repeat(maxConfigBytes - text.length - 2)}\n`;
  expect(maxConfigBytes).toBe(65_536);
  expect(Buffer.byteLength(padded)).toBe(65_536);
  await writeFile(configPath, padded);
  expect(await loadAppConfig(configPath, 'readOnly')).toEqual(opened);
  await writeFile(configPath, `${padded} `);
  await expectRefused(configPath, 'readOnly', unreadable);
});

test('refuses a directory and text that is not UTF-8 with the unreadable message', async () => {
  await writeFile(configPath, new Uint8Array([0x6f, 0x3a, 0x20, 0xff, 0xfe, 0x0a]));
  await expectRefused(configPath, 'createDefault', unreadable);
  await rm(configPath);
  await mkdir(configPath);
  await expectRefused(configPath, 'createDefault', unreadable);
});

test('a default file it cannot create is refused with the unwritable message and leaves nothing behind', async () => {
  const missing = join(folder, 'absent', 'config.yaml');
  await expectRefused(missing, 'createDefault', unwritable);
  await expect(stat(join(folder, 'absent'))).rejects.toThrow();
  expect(await readdir(folder, { recursive: true })).toEqual([]);
  await chmod(folder, 0o500);
  const result = await loadAppConfig(configPath, 'createDefault');
  if (process.getuid?.() === 0) expect(result).toEqual(defaultAppConfig);
  else expect(result).toEqual({ kind: 'configUnwritable' });
});

test('document problems are refused with fixed messages, an invalid value by its path', async () => {
  const text = serializeConfigDocument(defaultAppConfig);
  const problems: [string, string][] = [
    ['version: 2\n', 'config.yaml has a version this app does not support.'],
    ['sync: [\n', 'config.yaml is not valid YAML with settings at the top level.'],
    [`${text}extra: 1\n`, 'config.yaml contains a setting the app does not know. Remove it.'],
    [
      text.replace("time: '06:00'", "time: '25:00'").replace('time: 06:00', 'time: 25:00'),
      'config.yaml: sync.time is missing or has an invalid value.',
    ],
    [
      text.replace('oidc: null', 'oidc:\n  issuer: https://id.example.test/\n  clientId: app\n  label: Company\n  clientSecret: short'),
      'config.yaml: oidc.clientSecret is missing or has an invalid value.',
    ],
  ];
  for (const [document, message] of problems) {
    await writeFile(configPath, document);
    await expectRefused(configPath, 'readOnly', message);
  }
});

test('a saved change replaces the file atomically with mode 0600 and no temporary file left', async () => {
  await writeFile(configPath, 'old\n', { mode: 0o644 });
  const before = (await stat(configPath)).ino;
  const store = new ConfigStore(configPath, defaultAppConfig, writeConfigText);
  expect(await store.update(() => opened)).toBe('saved');
  expect(await readFile(configPath, 'utf8')).toBe(serializeConfigDocument(opened));
  expect((await stat(configPath)).ino).not.toBe(before);
  expect((await stat(configPath)).mode & 0o777).toBe(0o600);
  expect(await temporaryFiles(folder)).toEqual([]);
});

test('a completed rename counts as saved when the directory cannot be synced', async () => {
  await writeFile(configPath, 'old\n');
  const store = new ConfigStore(configPath, defaultAppConfig, writeConfigText);
  await chmod(folder, 0o300);
  try {
    if (process.getuid?.() !== 0) await expect(open(folder, 'r')).rejects.toThrow();
    expect(await store.update(() => opened)).toBe('saved');
  } finally {
    await chmod(folder, 0o700);
  }
  expect(await readFile(configPath, 'utf8')).toBe(serializeConfigDocument(opened));
  expect(await temporaryFiles(folder)).toEqual([]);
});

test('a failed rename keeps the old content, leaves no temporary file and answers settingsWriteFailed', async () => {
  await mkdir(configPath);
  await writeFile(join(configPath, 'kept'), 'old');
  const store = new ConfigStore(configPath, defaultAppConfig, writeConfigText);
  expect(await store.update(() => opened)).toBe('settingsWriteFailed');
  expect(store.current()).toEqual(defaultAppConfig);
  expect(await readFile(join(configPath, 'kept'), 'utf8')).toBe('old');
  expect(await temporaryFiles(folder)).toEqual([]);
});

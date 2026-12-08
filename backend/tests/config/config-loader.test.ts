import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultAppConfig } from '../../src/config/app-config';
import { serializeConfigDocument } from '../../src/config/config-document';
import { loadAppConfig } from '../../src/config/config-loader';

let folder: string;
let configPath: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ft-config-loader-'));
  configPath = join(folder, 'config.yaml');
});

afterEach(async () => {
  await chmod(folder, 0o700);
  await rm(folder, { recursive: true, force: true });
});

test('creates the canonical default file when missing', async () => {
  expect(await loadAppConfig(configPath, 'createDefault')).toEqual(defaultAppConfig);
  expect(await readFile(configPath, 'utf8')).toBe(serializeConfigDocument(defaultAppConfig));
});

test('reports a missing file in read-only mode without creating it', async () => {
  expect(await loadAppConfig(configPath, 'readOnly')).toEqual({ kind: 'configMissing' });
  expect(await readdir(folder)).toEqual([]);
});

test('reports a default file it cannot create', async () => {
  await chmod(folder, 0o500);
  const result = await loadAppConfig(configPath, 'createDefault');
  if (process.getuid?.() === 0) expect(result).toEqual(defaultAppConfig);
  else expect(result).toEqual({ kind: 'configUnwritable' });
});

test('reads an existing file in both modes', async () => {
  const text = serializeConfigDocument({ ...defaultAppConfig, registrationOpen: true });
  await writeFile(configPath, text);
  for (const mode of ['createDefault', 'readOnly'] as const) {
    expect(await loadAppConfig(configPath, mode)).toEqual({ ...defaultAppConfig, registrationOpen: true });
  }
});

test('reports an unreadable file', async () => {
  await writeFile(configPath, new Uint8Array([0xff]));
  expect(await loadAppConfig(configPath, 'createDefault')).toEqual({ kind: 'configUnreadable' });
});

test('reports a document problem', async () => {
  await writeFile(configPath, 'version: 2\n');
  expect(await loadAppConfig(configPath, 'readOnly')).toEqual({ kind: 'configVersionUnsupported' });
});

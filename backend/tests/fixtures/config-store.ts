import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AppConfig, defaultAppConfig } from '../../src/config/app-config';
import { serializeConfigDocument } from '../../src/config/config-document';
import { writeConfigText } from '../../src/config/config-file';
import { ConfigStore, type ConfigWriter } from '../../src/config/config-store';

let root: string | undefined;

function configRoot(): string {
  if (root === undefined) {
    const created = mkdtempSync(join(tmpdir(), 'fylgja-config-store-'));
    process.once('exit', () => rmSync(created, { recursive: true, force: true }));
    root = created;
  }
  return root;
}

export interface ConfigFile {
  readonly path: string;
  readonly store: ConfigStore;
}

export async function newConfigFile(overrides: Partial<AppConfig> = {}, write: ConfigWriter = writeConfigText): Promise<ConfigFile> {
  const directory = await mkdtemp(join(configRoot(), 'config-'));
  const path = join(directory, 'config.yaml');
  const initial: AppConfig = { ...defaultAppConfig, ...overrides };
  if ((await writeConfigText(path, serializeConfigDocument(initial))) !== 'written') throw new Error('config fixture not written');
  return { path, store: new ConfigStore(path, initial, write) };
}

export async function newConfigStore(overrides: Partial<AppConfig> = {}): Promise<ConfigStore> {
  return (await newConfigFile(overrides)).store;
}

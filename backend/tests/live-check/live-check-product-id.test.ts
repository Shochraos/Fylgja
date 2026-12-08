import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultAppConfig } from '../../src/config/app-config';
import { serializeConfigDocument } from '../../src/config/config-document';
import { readProductId } from '../../src/live-check/product-id';
import { newConfigFile } from '../fixtures/config-store';

const createdDirectories: string[] = [];

async function emptyDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'ft-live-product-id-'));
  createdDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  for (const directory of createdDirectories.splice(0)) await rm(directory, { recursive: true, force: true });
});

test('reads the product ID from the config file named by FINANCE_TRACKER_CONFIG_FILE', async () => {
  const { path } = await newConfigFile({ productId: 'SYNTHETIC-ING-PRODUCT' });
  expect(await readProductId({ FINANCE_TRACKER_CONFIG_FILE: path, FINANCE_TRACKER_PRODUCT_ID: 'OTHER' })).toBe('SYNTHETIC-ING-PRODUCT');
});

test('a missing file or a null product ID is productIdMissing, and nothing is created', async () => {
  const path = join(await emptyDirectory(), 'config.yaml');
  expect(await readProductId({ FINANCE_TRACKER_CONFIG_FILE: path, FINANCE_TRACKER_PRODUCT_ID: 'SYNTHETIC-ING-PRODUCT' })).toEqual({
    kind: 'productIdMissing',
  });
  expect(await Bun.file(path).exists()).toBe(false);
  const unset = await newConfigFile({ productId: null });
  expect(await readProductId({ FINANCE_TRACKER_CONFIG_FILE: unset.path })).toEqual({ kind: 'productIdMissing' });
});

test('any other load problem is passed on as it is and the file is left alone', async () => {
  const directory = await emptyDirectory();
  const invalidText = serializeConfigDocument(defaultAppConfig).replace('productId: null', 'productId: "bad!"');
  const invalid = join(directory, 'invalid.yaml');
  await writeFile(invalid, invalidText);
  const unknown = join(directory, 'unknown.yaml');
  await writeFile(unknown, 'version: 1\nsurprise: 1\n');
  const folder = join(directory, 'folder.yaml');
  await mkdir(folder);
  expect(await readProductId({ FINANCE_TRACKER_CONFIG_FILE: invalid })).toEqual({ kind: 'configValueInvalid', path: 'fints.productId' });
  expect(await readProductId({ FINANCE_TRACKER_CONFIG_FILE: unknown })).toEqual({ kind: 'configKeyUnknown' });
  expect(await readProductId({ FINANCE_TRACKER_CONFIG_FILE: folder })).toEqual({ kind: 'configUnreadable' });
  expect(await readFile(invalid, 'utf8')).toBe(invalidText);
});

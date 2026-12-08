import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maxConfigBytes, readConfigText, writeConfigText } from '../../src/config/config-file';

let folder: string;
let configPath: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ft-config-file-'));
  configPath = join(folder, 'config.yaml');
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function temporaryFiles(directory: string): Promise<string[]> {
  return (await readdir(directory)).filter((name) => name.endsWith('.tmp'));
}

test('reports a missing file', async () => {
  expect(await readConfigText(configPath)).toBe('missing');
});

test('reads a UTF-8 file', async () => {
  await writeFile(configPath, 'oidc: null # Grüße 𝄞\n');
  expect(await readConfigText(configPath)).toBe('oidc: null # Grüße 𝄞\n');
});

test('reads a file of exactly the maximum size', async () => {
  await writeFile(configPath, 'x'.repeat(maxConfigBytes));
  expect(await readConfigText(configPath)).toHaveLength(65536);
});

test('refuses a directory', async () => {
  await mkdir(configPath);
  expect(await readConfigText(configPath)).toBe('configUnreadable');
});

test('refuses a file over 64 KiB', async () => {
  await writeFile(configPath, 'x'.repeat(65537));
  expect(await readConfigText(configPath)).toBe('configUnreadable');
});

test('refuses text that is not UTF-8', async () => {
  await writeFile(configPath, new Uint8Array([0x6f, 0x3a, 0x20, 0xff, 0xfe, 0x0a]));
  expect(await readConfigText(configPath)).toBe('configUnreadable');
});

test('ignores a stale temporary file beside the config', async () => {
  await writeFile(configPath, 'version: 1\n');
  await writeFile(join(folder, 'config.yaml.0123456789abcdef.tmp'), 'half');
  expect(await readConfigText(configPath)).toBe('version: 1\n');
});

test('writes a new file with mode 0600 and no temporary file left', async () => {
  expect(await writeConfigText(configPath, 'version: 1\n')).toBe('written');
  expect(await readFile(configPath, 'utf8')).toBe('version: 1\n');
  expect((await stat(configPath)).mode & 0o777).toBe(0o600);
  expect(await temporaryFiles(folder)).toEqual([]);
});

test('replaces an existing file', async () => {
  await writeFile(configPath, 'old\n', { mode: 0o644 });
  const before = (await stat(configPath)).ino;
  expect(await writeConfigText(configPath, 'new\n')).toBe('written');
  expect(await readFile(configPath, 'utf8')).toBe('new\n');
  expect((await stat(configPath)).ino).not.toBe(before);
  expect((await stat(configPath)).mode & 0o777).toBe(0o600);
  expect(await temporaryFiles(folder)).toEqual([]);
});

test('reports a missing directory and leaves no temporary file', async () => {
  const missing = join(folder, 'absent', 'config.yaml');
  expect(await writeConfigText(missing, 'version: 1\n')).toBe('configUnwritable');
  await expect(stat(join(folder, 'absent'))).rejects.toThrow();
  expect(await readdir(folder, { recursive: true })).toEqual([]);
});

test('reports a completed rename as written when the directory cannot be synced', async () => {
  await writeFile(configPath, 'old\n');
  await chmod(folder, 0o300);
  try {
    if (process.getuid?.() !== 0) await expect(open(folder, 'r')).rejects.toThrow();
    expect(await writeConfigText(configPath, 'new\n')).toBe('written');
  } finally {
    await chmod(folder, 0o700);
  }
  expect(await readFile(configPath, 'utf8')).toBe('new\n');
  expect(await temporaryFiles(folder)).toEqual([]);
});

test('keeps the old content and leaves no temporary file when the rename fails', async () => {
  await mkdir(configPath);
  await writeFile(join(configPath, 'kept'), 'old');
  expect(await writeConfigText(configPath, 'new\n')).toBe('configUnwritable');
  expect(await readFile(join(configPath, 'kept'), 'utf8')).toBe('old');
  expect(await temporaryFiles(folder)).toEqual([]);
});

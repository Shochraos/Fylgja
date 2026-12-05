import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export const maxConfigBytes = 65536;

const fileMode = 0o600;

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

async function openForReading(path: string): Promise<FileHandle | 'missing' | 'configUnreadable'> {
  try {
    return await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? 'missing' : 'configUnreadable';
  }
}

async function boundedBytes(handle: FileHandle): Promise<Uint8Array | undefined> {
  if (!(await handle.stat()).isFile()) return undefined;
  const buffer = new Uint8Array(maxConfigBytes + 1);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return filled <= maxConfigBytes ? buffer.subarray(0, filled) : undefined;
}

export async function readConfigText(path: string): Promise<string | 'missing' | 'configUnreadable'> {
  const handle = await openForReading(path);
  if (typeof handle === 'string') return handle;
  try {
    const bytes = await boundedBytes(handle);
    return bytes === undefined ? 'configUnreadable' : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return 'configUnreadable';
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function writeDurably(path: string, text: string): Promise<void> {
  const handle = await open(path, 'wx', fileMode);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writeConfigText(path: string, text: string): Promise<'written' | 'configUnwritable'> {
  const directory = dirname(path);
  const temporaryPath = join(directory, `${basename(path)}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    await writeDurably(temporaryPath, text);
    await rename(temporaryPath, path);
  } catch {
    await unlink(temporaryPath).catch(() => undefined);
    return 'configUnwritable';
  }
  await syncDirectory(directory).catch(() => undefined);
  return 'written';
}

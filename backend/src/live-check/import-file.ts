import { constants } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';

const maxImportBytes = 16 * 1024 * 1024;
const chunkSize = 64 * 1024;

async function readBounded(handle: FileHandle, limit: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let length = 0;
  while (length <= limit) {
    const chunk = Buffer.alloc(Math.min(chunkSize, limit + 1 - length));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, length);
    if (bytesRead === 0) return Buffer.concat(chunks, length);
    chunks.push(chunk.subarray(0, bytesRead));
    length += bytesRead;
  }
  return undefined;
}

async function readText(handle: FileHandle): Promise<string | undefined> {
  const info = await handle.stat();
  if (!info.isFile() || info.size > maxImportBytes) return undefined;
  const bytes = await readBounded(handle, maxImportBytes);
  return bytes === undefined ? undefined : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export async function readImportFile(path: string): Promise<string | undefined> {
  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    return await readText(handle);
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => {});
  }
}

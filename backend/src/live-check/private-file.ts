import { constants } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { isRecord } from '../banking/fints/checks';

export type PrivateText = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'missing' | 'unsafe' | 'invalid' };

export interface PrivateTextOptions {
  readonly closeFailureIsFatal?: boolean;
  readonly mode?: number;
}

const chunkSize = 64 * 1024;

function errorCode(error: unknown): unknown {
  return isRecord(error) ? error.code : undefined;
}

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

async function inspect(handle: FileHandle, owner: number, limit: number, mode: number | undefined): Promise<PrivateText> {
  const file = await handle.stat();
  if (!file.isFile() || file.uid !== owner || (file.mode & 0o077) !== 0) return { kind: 'unsafe' };
  if (mode !== undefined && (file.mode & 0o7777) !== mode) return { kind: 'unsafe' };
  if (file.size > limit) return { kind: 'invalid' };
  const bytes = await readBounded(handle, limit);
  if (bytes === undefined) return { kind: 'invalid' };
  try {
    return { kind: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { kind: 'invalid' };
  }
}

export async function readPrivateText(path: string, limit: number, options: PrivateTextOptions = {}): Promise<PrivateText> {
  const owner = process.geteuid?.();
  if (owner === undefined) return { kind: 'unsafe' };
  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    return { kind: errorCode(error) === 'ENOENT' ? 'missing' : 'unsafe' };
  }
  let result: PrivateText;
  try {
    result = await inspect(handle, owner, limit, options.mode);
  } catch {
    result = { kind: 'unsafe' };
  }
  try {
    await handle.close();
  } catch {
    if (options.closeFailureIsFatal) return { kind: 'unsafe' };
  }
  return result;
}

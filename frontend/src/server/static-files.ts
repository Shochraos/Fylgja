import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

// The built client files the page server may answer with. Requests match the
// map by exact URL path; nothing from a request is ever joined into a file path.

/** Maps `/<path relative to dir, forward slashes>` to the absolute path of every file under `dir`. */
export async function listStaticFiles(dir: string): Promise<ReadonlyMap<string, string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    files.set(`/${relative(dir, file).split(sep).join('/')}`, file);
  }
  return files;
}

const hashedAssets = '/assets/';

/** Vite hashes every file under `/assets/`, so those never change; anything else is revalidated. */
export function staticCacheControl(path: string): string {
  return path.startsWith(hashedAssets) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Gives the path of a shell program that stands in for Python, and removes it afterwards. */
export async function withProgram<T>(body: string, run: (path: string, folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'fylgja-program-'));
  try {
    const path = join(folder, 'program');
    await writeFile(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o700);
    return await run(path, folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

import { constants, realpathSync } from 'node:fs';
import { type FileHandle, lstat, open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { accountDay, daysBefore, isIngDate, isRecord } from '../banking/fints/checks';
import { isAccountKey, isTrustedAncestor } from '../banking/state-store';

export type LiveCommand =
  | { readonly kind: 'read'; readonly dir: string; readonly from: string; readonly to: string }
  | { readonly kind: 'reset-auth'; readonly dir: string }
  | { readonly kind: 'recover'; readonly dir: string };

export interface LiveConfig {
  readonly accountKey: string;
  readonly iban: string;
  readonly productId: string;
}

export type SetupProblem = 'usage' | 'directoryInsideRepository' | 'windowInvalid' | 'configMissing' | 'configUnsafe' | 'configInvalid';

const configName = 'config.json';
const configLimit = 4096;
const windowDays = 90;

export const setupMessages: Readonly<Record<SetupProblem, string>> = {
  usage: 'Usage: bun run live-check read --from=YYYY-MM-DD --to=YYYY-MM-DD [--dir=PATH] | reset-auth [--dir=PATH] | recover [--dir=PATH]',
  directoryInsideRepository: 'Choose a data directory outside the repository checkout.',
  windowInvalid: 'Choose closed days within the last 90 days, with --from on or before --to.',
  configMissing: 'Create config.json in the data directory first. See the README.',
  configUnsafe: 'The data directory and config.json must belong to you and be private (chmod 700 and 600).',
  configInvalid: 'config.json must contain only accountKey, iban and productId, all valid.',
};

export function defaultDataDirectory(env: Readonly<Record<string, string | undefined>>, home: string): string {
  const state = env.XDG_STATE_HOME;
  const base = state !== undefined && isAbsolute(state) ? state : join(home, '.local', 'state');
  return join(base, 'finance-tracker', 'ing-live');
}

function parseOptions(args: readonly string[], allowed: readonly string[]): Map<string, string> | undefined {
  const options = new Map<string, string>();
  for (const arg of args) {
    const match = /^--([a-z]+)=(.+)$/s.exec(arg);
    const name = match?.[1];
    const value = match?.[2];
    if (name === undefined || value === undefined || !allowed.includes(name) || options.has(name)) return undefined;
    options.set(name, value);
  }
  return options;
}

export function parseCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  cwd: string,
): LiveCommand | undefined {
  const [command, ...rest] = args;
  if (command === 'read') {
    const options = parseOptions(rest, ['from', 'to', 'dir']);
    const from = options?.get('from');
    const to = options?.get('to');
    if (options === undefined || from === undefined || to === undefined) return undefined;
    return { kind: 'read', dir: resolve(cwd, options.get('dir') ?? defaultDataDirectory(env, home)), from, to };
  }
  if (command === 'reset-auth' || command === 'recover') {
    const options = parseOptions(rest, ['dir']);
    if (options === undefined) return undefined;
    return { kind: command, dir: resolve(cwd, options.get('dir') ?? defaultDataDirectory(env, home)) };
  }
  return undefined;
}

function contains(path: string, root: string): boolean {
  const difference = relative(root, path);
  return difference === '' || (difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference));
}

function realLocation(path: string): string {
  const pending: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(current), ...pending.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      pending.push(basename(current));
      current = parent;
    }
  }
}

export function isInsideDirectory(path: string, root: string): boolean {
  return contains(resolve(path), resolve(root)) || contains(realLocation(path), realLocation(root));
}

export function checkWindow(from: string, to: string, now: Date): boolean {
  if (!isIngDate(from) || !isIngDate(to) || from > to) return false;
  const today = accountDay(now);
  return to < today && from >= daysBefore(today, windowDays);
}

function errorCode(error: unknown): unknown {
  return isRecord(error) ? error.code : undefined;
}

function parseConfig(text: string): LiveConfig | 'configInvalid' {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'configInvalid';
  }
  if (!isRecord(value) || Array.isArray(value)) return 'configInvalid';
  const keys = Object.keys(value).sort();
  if (keys.join() !== 'accountKey,iban,productId') return 'configInvalid';
  const { accountKey, iban, productId } = value;
  if (!isAccountKey(accountKey)) return 'configInvalid';
  if (typeof iban !== 'string' || !/^DE\d{20}$/.test(iban)) return 'configInvalid';
  if (typeof productId !== 'string' || !/^[A-Za-z0-9_-]{1,25}$/.test(productId)) return 'configInvalid';
  return { accountKey, iban, productId };
}

async function readBounded(handle: FileHandle): Promise<Buffer | undefined> {
  const buffer = Buffer.alloc(configLimit + 1);
  let length = 0;
  while (length <= configLimit) {
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
    if (bytesRead === 0) return buffer.subarray(0, length);
    length += bytesRead;
  }
  return undefined;
}

async function inspectConfig(handle: FileHandle, owner: number): Promise<LiveConfig | SetupProblem> {
  const file = await handle.stat();
  if (!file.isFile() || file.uid !== owner || (file.mode & 0o077) !== 0) return 'configUnsafe';
  if (file.size > configLimit) return 'configInvalid';
  const bytes = await readBounded(handle);
  if (bytes === undefined) return 'configInvalid';
  try {
    return parseConfig(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return 'configInvalid';
  }
}

async function checkPath(dir: string, owner: number): Promise<SetupProblem | undefined> {
  const ancestors: string[] = [];
  for (let current = dirname(dir); current !== dirname(current); current = dirname(current)) ancestors.unshift(current);
  ancestors.unshift(parse(dir).root);
  for (const ancestor of ancestors) {
    try {
      if (!isTrustedAncestor(await lstat(ancestor), owner)) return 'configUnsafe';
    } catch (error) {
      return errorCode(error) === 'ENOENT' ? 'configMissing' : 'configUnsafe';
    }
  }
  try {
    const directory = await lstat(dir);
    if (!directory.isDirectory() || directory.uid !== owner || (directory.mode & 0o077) !== 0) return 'configUnsafe';
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? 'configMissing' : 'configUnsafe';
  }
  return undefined;
}

export async function loadConfig(dir: string): Promise<LiveConfig | SetupProblem> {
  const owner = process.geteuid?.();
  if (owner === undefined) return 'configUnsafe';
  const path = resolve(dir);
  const problem = await checkPath(path, owner);
  if (problem !== undefined) return problem;
  let handle: FileHandle;
  try {
    handle = await open(join(path, configName), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? 'configMissing' : 'configUnsafe';
  }
  let result: LiveConfig | SetupProblem;
  try {
    result = await inspectConfig(handle, owner);
  } catch {
    result = 'configUnsafe';
  }
  await handle.close().catch(() => undefined);
  return result;
}

import { dlopen, read } from 'bun:ffi';
import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { failureReason, isCalendarDate as isDate, isRecord, isUnknownArray, requireValid, ValidationError } from './fints/checks';
import type { FailureReason } from './fints/types';

const maxStateBytes = 16 * 1024 * 1024;
const interruptedRunName = 'interrupted-run.json';
const stateName = 'state.json';
const digestPattern = /^[0-9a-f]{64}$/;
const minorUnitsPattern = /^(?:0|-?[1-9][0-9]*)$/;
const emptyState = Object.freeze({ authHalted: false, session: null, committed: null });
const LOCK_EX = 2;
const LOCK_NB = 4;
const EWOULDBLOCK = 11;

function loadFlock() {
  return dlopen('libc.so.6', {
    flock: { args: ['i32', 'i32'], returns: 'i32' },
    __errno_location: { args: [], returns: 'ptr' },
  });
}

let libc: ReturnType<typeof loadFlock> | undefined;

function tryLockDirectory(directory: FileHandle): boolean {
  try {
    libc ??= loadFlock();
  } catch {
    throw new ValidationError('platformUnsupported');
  }
  const { flock, __errno_location } = libc.symbols;
  if (flock(directory.fd, LOCK_EX | LOCK_NB) === 0) return true;
  const errno = __errno_location();
  if (errno !== null && read.i32(errno) === EWOULDBLOCK) return false;
  throw new ValidationError('stateUnreadable');
}

interface DateRange {
  readonly from: string;
  readonly to: string;
}

export interface BookingOccurrence {
  readonly text: string;
  readonly reference: string | null;
}

export interface BookingEvidence {
  readonly date: string;
  readonly key: string;
  readonly occurrences: readonly BookingOccurrence[];
}

export interface CommittedState {
  readonly window: DateRange;
  readonly through: string;
  readonly rows: readonly BookingEvidence[];
  readonly balance: { readonly amountMinor: string; readonly currency: string; readonly observedAt: string };
}

interface AccountState {
  readonly authHalted: boolean;
  readonly session: string | null;
  readonly committed: CommittedState | null;
}

interface StateTransaction {
  readonly state: AccountState;
  commit(next: AccountState): Promise<void>;
}

const stateVersion = 2;

interface StateFile extends AccountState {
  readonly version: typeof stateVersion;
  readonly account: string;
}

type StoreFailure = { readonly kind: 'busy' } | { readonly kind: 'failed'; readonly reason: FailureReason };
type AccountFailure = StoreFailure | { readonly kind: 'recoveryRequired'; readonly reason: FailureReason };
export type RecoveryResult = { readonly kind: 'recovered' } | { readonly kind: 'notNeeded' } | StoreFailure;

export function stateDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function recordWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export { isDate };

export function isObservationTime(value: unknown): value is string {
  if (isDate(value)) return true;
  return (
    typeof value === 'string' &&
    isDate(value.slice(0, 10)) &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) &&
    !/\s/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

export function isCurrency(value: unknown): value is string {
  return typeof value === 'string' && value.length === 3 && /^[A-Z]{3}$/.test(value);
}

export function isAccountKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value);
}

export function isSession(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[^\x21-\x7e]/.test(value);
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && digestPattern.test(value);
}

function isMinorUnits(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && minorUnitsPattern.test(value) && !/\s/.test(value);
}

function isOccurrence(value: unknown): value is BookingOccurrence {
  return recordWithKeys(value, ['text', 'reference']) && isDigest(value.text) && (value.reference === null || isDigest(value.reference));
}

function isEvidence(value: unknown): value is BookingEvidence {
  if (
    !recordWithKeys(value, ['date', 'key', 'occurrences']) ||
    !isDate(value.date) ||
    !isDigest(value.key) ||
    !isUnknownArray(value.occurrences) ||
    value.occurrences.length === 0
  )
    return false;
  for (const occurrence of value.occurrences) {
    if (!isOccurrence(occurrence)) return false;
  }
  return true;
}

function isCommitted(value: unknown): value is CommittedState {
  if (!recordWithKeys(value, ['window', 'through', 'rows', 'balance'])) return false;
  const { window, through, rows, balance } = value;
  if (!recordWithKeys(window, ['from', 'to']) || !isDate(window.from) || !isDate(window.to) || !isDate(through)) return false;
  if (window.from > window.to || window.to > through || !isUnknownArray(rows)) return false;
  if (!recordWithKeys(balance, ['amountMinor', 'currency', 'observedAt'])) return false;
  if (!isMinorUnits(balance.amountMinor) || !isCurrency(balance.currency) || !isObservationTime(balance.observedAt)) return false;

  const keys = new Set<string>();
  for (const row of rows) {
    if (!isEvidence(row) || row.date > through || keys.has(row.key)) return false;
    keys.add(row.key);
  }
  return true;
}

function isStateFile(value: unknown, account: string): value is StateFile {
  return (
    recordWithKeys(value, ['version', 'account', 'authHalted', 'session', 'committed']) &&
    value.version === stateVersion &&
    value.account === account &&
    typeof value.authHalted === 'boolean' &&
    (value.session === null || isSession(value.session)) &&
    (value.committed === null ? value.session === null : isCommitted(value.committed))
  );
}

function hasCode(error: unknown, code: string): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === code;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false;
    throw new ValidationError('stateUnreadable');
  }
}

async function openDirectory(path: string): Promise<FileHandle> {
  return open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
}

async function syncParent(path: string): Promise<void> {
  const parent = await openDirectory(dirname(path));
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}

export function isTrustedAncestor(info: Stats, owner: number): boolean {
  const trustedOwner = info.uid === owner || info.uid === 0;
  const safePermissions = (info.mode & 0o022) === 0 || (info.mode & 0o1000) !== 0;
  return info.isDirectory() && trustedOwner && safePermissions;
}

async function prepareDirectory(path: string): Promise<FileHandle> {
  const owner = process.geteuid?.();
  requireValid(owner !== undefined, 'platformUnsupported');
  const ancestors = [];
  for (let current = path; current !== dirname(current); current = dirname(current)) ancestors.unshift(current);
  for (const ancestor of ancestors) {
    let info: Stats;
    try {
      info = await lstat(ancestor);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
      try {
        await mkdir(ancestor, { mode: 0o700 });
      } catch (createError) {
        if (!hasCode(createError, 'EEXIST')) throw new ValidationError('stateWriteFailed');
      }
      info = await lstat(ancestor);
      await stateWrite(() => syncParent(ancestor));
    }
    requireValid(isTrustedAncestor(info, owner), 'statePathUnsafe');
  }

  const directory = await openDirectory(path);
  try {
    const info = await directory.stat();
    const privateDirectory = info.isDirectory() && info.uid === owner && (info.mode & 0o7777) === 0o700;
    requireValid(privateDirectory, 'statePathUnsafe');
    await stateWrite(() => syncParent(path));
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

async function readState(path: string, account: string): Promise<AccountState | null> {
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return null;
    throw new ValidationError(hasCode(error, 'ELOOP') ? 'statePathUnsafe' : 'stateUnreadable');
  }
  try {
    try {
      const info = await file.stat();
      const privateFile = info.isFile() && info.uid === process.geteuid?.() && info.nlink === 1 && (info.mode & 0o7777) === 0o600;
      requireValid(privateFile, 'statePathUnsafe');
      requireValid(info.size <= maxStateBytes, 'stateUnreadable');
      const bytes = await file.readFile();
      requireValid(bytes.byteLength === info.size, 'stateUnreadable');
      const envelope: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      requireValid(recordWithKeys(envelope, ['checksum', 'state']) && isRecord(envelope.state), 'stateUnreadable');
      requireValid(envelope.checksum === stateDigest(envelope.state), 'stateUnreadable');
      const state = envelope.state;
      requireValid(typeof state.version === 'number' && Number.isSafeInteger(state.version), 'stateUnreadable');
      requireValid(state.version === stateVersion, 'stateVersionUnsupported');
      requireValid(isDigest(state.account), 'stateUnreadable');
      requireValid(state.account === account, 'accountKeyMismatch');
      requireValid(isStateFile(state, account), 'stateUnreadable');
      const { authHalted, session, committed } = state;
      return { authHalted, session, committed };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError('stateUnreadable');
  }
}

async function stateWrite(operation: () => Promise<void>): Promise<void> {
  try {
    await operation();
  } catch {
    throw new ValidationError('stateWriteFailed');
  }
}

async function writeState(path: string, directory: FileHandle, account: string, next: AccountState): Promise<void> {
  await stateWrite(async () => {
    const state: StateFile = {
      version: stateVersion,
      account,
      authHalted: next.authHalted,
      session: next.session,
      committed: next.committed,
    };
    requireValid(isStateFile(state, account), 'stateWriteFailed');
    const bytes = JSON.stringify({ checksum: stateDigest(state), state });
    requireValid(Buffer.byteLength(bytes) <= maxStateBytes, 'stateWriteFailed');

    const temporary = join(dirname(path), `.state-${randomUUID()}.tmp`);
    const file = await open(temporary, 'wx', 0o600);
    let renamed = false;
    try {
      try {
        await file.chmod(0o600);
        await file.writeFile(bytes, 'utf8');
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, path);
      renamed = true;
      await directory.sync();
    } finally {
      if (!renamed) await unlink(temporary);
    }
  });
}

async function retireInterruptedRun(path: string, directory: FileHandle, account: string, prior: AccountState): Promise<void> {
  await stateWrite(async () => {
    await unlink(path);
    try {
      await directory.sync();
    } catch (error) {
      await writeState(path, directory, account, prior);
      throw error;
    }
  });
}

function defaultDirectory(): string {
  const xdgState = process.env.XDG_STATE_HOME;
  const base = xdgState && isAbsolute(xdgState) ? xdgState : join(homedir(), '.local', 'state');
  return join(base, 'finance-tracker');
}

export class LocalStateStore {
  readonly #directory: string;

  constructor(directory: string = defaultDirectory()) {
    this.#directory = resolve(directory);
  }

  async #withLock<Result>(operation: (directory: FileHandle) => Promise<Result>): Promise<Result | StoreFailure> {
    if (process.platform !== 'linux') return { kind: 'failed', reason: 'platformUnsupported' };
    try {
      const directory = await prepareDirectory(this.#directory).catch((error: unknown) => {
        if (error instanceof ValidationError) throw error;
        const unsafe = ['EACCES', 'EPERM', 'ELOOP', 'ENOTDIR'].some((code) => hasCode(error, code));
        throw new ValidationError(unsafe ? 'statePathUnsafe' : 'stateUnreadable');
      });
      try {
        if (!tryLockDirectory(directory)) return { kind: 'busy' };
        return await operation(directory);
      } finally {
        await directory.close();
      }
    } catch (error) {
      return { kind: 'failed', reason: failureReason(error) };
    }
  }

  async withAccount<Result>(
    accountKey: string,
    operation: (transaction: StateTransaction) => Promise<Result>,
  ): Promise<Result | AccountFailure> {
    if (!isAccountKey(accountKey)) return { kind: 'failed', reason: 'invalidWindow' };
    return this.#withLock<Result | AccountFailure>(async (directory) => {
      const interruptedRun = join(this.#directory, interruptedRunName);
      if (await exists(interruptedRun)) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
      const statePath = join(this.#directory, stateName);
      const account = stateDigest(['account', accountKey]);
      const state = (await readState(statePath, account)) ?? emptyState;
      await writeState(interruptedRun, directory, account, state);

      let active = true;
      let pendingCommit: Promise<void> | undefined;
      const commit = (next: AccountState): Promise<void> => {
        if (!active || pendingCommit) return Promise.reject(new ValidationError('stateWriteFailed'));
        pendingCommit = writeState(statePath, directory, account, next);
        void pendingCommit.catch(() => {});
        return pendingCommit;
      };
      let result: Result;
      try {
        result = await operation({ state, commit });
      } finally {
        active = false;
        await pendingCommit;
      }
      await retireInterruptedRun(interruptedRun, directory, account, state);
      return result;
    });
  }

  async recoverInterruptedRun(accountKey: string, acknowledgement: { readonly acknowledgeUnknownOutcome: true }): Promise<RecoveryResult> {
    if (!isAccountKey(accountKey)) return { kind: 'failed', reason: 'invalidWindow' };
    if (acknowledgement?.acknowledgeUnknownOutcome !== true) return { kind: 'failed', reason: 'recoveryAcknowledgementRequired' };
    return this.#withLock<RecoveryResult>(async (directory) => {
      const account = stateDigest(['account', accountKey]);
      const interruptedRun = join(this.#directory, interruptedRunName);
      const prior = await readState(interruptedRun, account);
      if (!prior) return { kind: 'notNeeded' };
      const statePath = join(this.#directory, stateName);
      const current = await readState(statePath, account);
      if (!current && (prior.committed || prior.authHalted)) return { kind: 'failed', reason: 'stateUnreadable' };
      await writeState(statePath, directory, account, { ...prior, authHalted: true });
      await retireInterruptedRun(interruptedRun, directory, account, prior);
      return { kind: 'recovered' };
    });
  }

  async resetAuth(accountKey: string): Promise<{ readonly kind: 'reset' } | AccountFailure> {
    return this.withAccount<{ readonly kind: 'reset' }>(accountKey, async ({ state, commit }) => {
      if (state.authHalted) await commit({ ...state, authHalted: false, session: null });
      return { kind: 'reset' };
    });
  }
}

import type { FinTSTransport } from 'lib-fints';
import type { BankCredentials } from '../banking/bank-credentials';
import type { DepotOutcome, DepotSyncResult } from '../banking/depot-sync';
import { syncDepots } from '../banking/depot-sync';
import { accountDay } from '../banking/fints/checks';
import { createIngConnection, type IngConnection } from '../banking/fints/ing-connection';
import type { FailureReason } from '../banking/fints/types';
import { listLogin } from '../banking/login-listing';
import { type LoginSyncResult, syncLogin } from '../banking/login-sync';
import type { RunKind } from '../banking/run-kind';
import { type RunResult, type RunSummary, summarizeListing, summarizeSync } from '../banking/run-summary';
import { syncWindow } from '../banking/sync-window';
import type { Database } from '../storage/database';
import type { PostgresBankCredentials } from '../storage/postgres-bank-credentials';
import type { PostgresLoginRuns } from '../storage/postgres-login-runs';
import { type LoginStores, loadLoginStores } from './login-stores';
import { debugBlock } from './run-trace';
import { RunTraceRecorder } from './run-trace-recorder';

type LoginRuns = Pick<PostgresLoginRuns, 'start' | 'finish' | 'recordDepot' | 'replaceListing'>;

export interface LoginJobDeps {
  readonly db: Database;
  readonly sessionKey: CryptoKey;
  readonly credentials: PostgresBankCredentials;
  readonly runs: LoginRuns;
  readonly productId: () => string | null;
  readonly transport: () => FinTSTransport;
  readonly clock: () => Date;
  readonly loadStores?: typeof loadLoginStores;
  /** The newest stored bank read of any account, asked before a sync starts, so that the hook can tell what is new. */
  readonly newestRun?: () => Promise<number>;
  /** Runs after a sync that read its accounts, before the run is recorded as finished; a failure in it changes nothing. */
  readonly afterSync?: (loginId: string, afterRun: number | null) => Promise<void>;
  readonly debug?: (block: string) => void;
}

const unexpected: RunSummary = Object.freeze({ result: 'failed', reason: 'unexpectedError', approvalRequested: false });
const listingNotSaved: RunSummary = Object.freeze({ result: 'failed', reason: 'deliveryFailed', approvalRequested: false });
const loginVanished: RunSummary = Object.freeze({ result: 'failed', reason: 'stateUnreadable', approvalRequested: false });

function refused(result: RunResult): RunSummary {
  return { result, reason: null, approvalRequested: false };
}

interface Connected {
  readonly stores: LoginStores;
  readonly connection: IngConnection;
  readonly trace: RunTraceRecorder | undefined;
}

function connect(
  deps: LoginJobDeps,
  productId: string,
  login: BankCredentials,
  stores: LoginStores,
  kind: RunKind,
  trace: RunTraceRecorder | undefined,
): IngConnection {
  const tracked = kind === 'sync';
  const accounts = tracked ? stores.accounts.map(({ accountKey, iban }) => ({ accountKey, iban })) : [];
  const depots = tracked ? stores.depots.map(({ depotKey, depotNumber }) => ({ depotKey, depotNumber })) : [];
  const profile = { productId, userId: login.username, pin: login.pin, accounts, depots };
  const transport = deps.transport();
  if (trace === undefined) return createIngConnection(profile, transport, deps.clock);
  return createIngConnection(profile, transport, deps.clock, trace.diagnostics());
}

async function runListing(deps: LoginJobDeps, loginId: string, { stores, connection, trace }: Connected): Promise<RunSummary> {
  const listed = await listLogin(stores.bankStore, stores.loginKey, connection);
  trace?.note(listed);
  if (listed.kind === 'listed') {
    try {
      await deps.runs.replaceListing(loginId, listed.accounts, deps.clock());
    } catch {
      return listingNotSaved;
    }
  }
  return summarizeListing(listed);
}

function hasRead({ result }: RunSummary): boolean {
  return result === 'complete' || result === 'partial';
}

function depotsMayRun(accounts: LoginSyncResult): boolean {
  return accounts.kind === 'synced' && hasRead(summarizeSync(accounts, undefined));
}

function depotReason(result: DepotOutcome['result']): FailureReason | null {
  return 'reason' in result ? result.reason : null;
}

async function recordDepots(deps: LoginJobDeps, loginId: string, depots: DepotSyncResult): Promise<void> {
  if (depots.kind !== 'synced') return;
  const at = deps.clock();
  for (const { depotKey, result } of depots.depots) {
    try {
      await deps.runs.recordDepot(loginId, depotKey, result.kind, depotReason(result), at);
    } catch {}
  }
}

async function runSync(deps: LoginJobDeps, loginId: string, { stores, connection, trace }: Connected): Promise<RunSummary> {
  const today = accountDay(deps.clock());
  const reads = stores.accounts.map(({ accountKey, through }) => ({ accountKey, ...syncWindow(through, today) }));
  const accounts = await syncLogin(stores.bankStore, stores.loginKey, reads, connection);
  trace?.note(accounts);
  if (stores.depots.length === 0 || !depotsMayRun(accounts)) return summarizeSync(accounts, undefined);
  const depotKeys = stores.depots.map(({ depotKey }) => depotKey);
  const depots = await syncDepots(stores.bankStore, stores.depotStore, stores.loginKey, depotKeys, connection);
  trace?.note(depots);
  const summary = summarizeSync(accounts, depots);
  await recordDepots(deps, loginId, depots);
  return summary;
}

async function runWithStoredLogin(
  deps: LoginJobDeps,
  loginId: string,
  kind: RunKind,
  trace: RunTraceRecorder | undefined,
): Promise<RunSummary> {
  const opened = await deps.credentials.open(loginId);
  if (opened.kind === 'missing') return refused('credentialsMissing');
  if (opened.kind === 'unreadable') return refused('credentialsUnreadable');
  const productId = deps.productId();
  if (productId === null) return refused('bankAccessUnconfigured');
  const stores = await (deps.loadStores ?? loadLoginStores)(deps.db, deps.sessionKey, loginId);
  if (stores === undefined) return loginVanished;
  const connected = { stores, connection: connect(deps, productId, opened.credentials, stores, kind, trace), trace };
  return kind === 'listing' ? runListing(deps, loginId, connected) : runSync(deps, loginId, connected);
}

/** Null when it is unknown; a sync runs without it. */
async function newestRunBefore(deps: LoginJobDeps, kind: RunKind): Promise<number | null> {
  if (kind !== 'sync') return null;
  try {
    return (await deps.newestRun?.()) ?? null;
  } catch {
    return null;
  }
}

async function runAfterSync(deps: LoginJobDeps, loginId: string, afterRun: number | null): Promise<void> {
  try {
    await deps.afterSync?.(loginId, afterRun);
  } catch {}
}

function writeDebug(deps: LoginJobDeps, kind: RunKind, loginId: string, summary: RunSummary, trace: RunTraceRecorder | undefined): void {
  if (deps.debug === undefined || trace === undefined) return;
  try {
    deps.debug(debugBlock(kind, loginId, summary, trace.lines(summary.reason)));
  } catch {}
}

export async function runLoginJob(deps: LoginJobDeps, loginId: string, kind: RunKind): Promise<RunSummary> {
  const trace = deps.debug === undefined ? undefined : new RunTraceRecorder();
  const afterRun = await newestRunBefore(deps, kind);
  let summary: RunSummary;
  try {
    await deps.runs.start(loginId, kind, deps.clock());
    summary = await runWithStoredLogin(deps, loginId, kind, trace);
  } catch {
    summary = unexpected;
  }
  if (kind === 'sync' && hasRead(summary)) await runAfterSync(deps, loginId, afterRun);
  try {
    await deps.runs.finish(loginId, summary, deps.clock());
  } catch {}
  writeDebug(deps, kind, loginId, summary, trace);
  return summary;
}

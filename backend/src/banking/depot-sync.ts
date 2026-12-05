import type { LoginState, LoginStore, LoginTransaction, StoreFailure } from './account-store';
import { type DepotStore, depotValueCurrency } from './depot-store';
import { isDepotStatement } from './depot-store-checks';
import { haltsAuthentication } from './fints/auth-halt-reasons';
import { isRecord } from './fints/checks';
import { type DepotReadResult, type DepotStatement, type FailureReason, isFailureReason } from './fints/types';
import { isSession } from './state-values';

export interface DepotReader {
  readDepot(depotKey: string, previousSession?: string): Promise<DepotReadResult>;
  session(): string | undefined;
}

export type DepotOutcome =
  | { readonly depotKey: string; readonly result: { readonly kind: 'saved'; readonly statement: DepotStatement } }
  | { readonly depotKey: string; readonly result: Exclude<DepotReadResult, { kind: 'complete' }> }
  | { readonly depotKey: string; readonly result: { readonly kind: 'deliveryFailed'; readonly reason: FailureReason } }
  | { readonly depotKey: string; readonly result: { readonly kind: 'notRead' } };

export type DepotSyncResult =
  | { readonly kind: 'synced'; readonly depots: readonly DepotOutcome[] }
  | { readonly kind: 'recoveryRequired'; readonly reason: 'interruptedRun' }
  | { readonly kind: 'authHalted' }
  | StoreFailure;

export const depotScopedReasons: ReadonlySet<FailureReason> = new Set<FailureReason>([
  'accountNotFound',
  'accountNotSupported',
  'ordersUnavailable',
  'statementAccountMismatch',
  'statementSequenceBroken',
  'depotInvalid',
  'depotIncomplete',
]);

export function continuesAfter(result: DepotOutcome['result']): boolean {
  switch (result.kind) {
    case 'saved':
    case 'deliveryFailed':
      return true;
    case 'incomplete':
    case 'failed':
      return depotScopedReasons.has(result.reason);
    default:
      return false;
  }
}

const invalidRead = { kind: 'incomplete', reason: 'readResultInvalid' } as const satisfies DepotReadResult;

function decodeFailure(result: Record<string, unknown>): DepotReadResult {
  const { kind, reason } = result;
  if (!isFailureReason(reason)) return invalidRead;
  if (kind === 'actionRequired') return { kind, reason };
  if (kind === 'incomplete') return { kind, reason };
  if (kind !== 'failed') return invalidRead;
  const { authRejected } = result;
  if (typeof authRejected !== 'boolean') return invalidRead;
  if (authRejected && !haltsAuthentication(reason)) return invalidRead;
  return { kind, authRejected, reason };
}

function decodeRead(result: unknown): DepotReadResult {
  try {
    if (!isRecord(result)) return invalidRead;
    if (result.kind !== 'complete') return decodeFailure(result);
    const { statement, session } = result;
    if (!isSession(session) || !isDepotStatement(statement, depotValueCurrency)) return invalidRead;
    return { kind: 'complete', statement, session };
  } catch {
    return invalidRead;
  }
}

async function readAndSave(depots: DepotStore, depotKey: string, read: DepotReadResult): Promise<DepotOutcome> {
  if (read.kind !== 'complete') return { depotKey, result: read };
  const saved = await depots.saveDepotStatement(depotKey, read.statement);
  if (saved.kind === 'saved') return { depotKey, result: { kind: 'saved', statement: read.statement } };
  return { depotKey, result: { kind: 'deliveryFailed', reason: saved.kind === 'failed' ? saved.reason : 'deliveryFailed' } };
}

function nextState(loaded: LoginState, rejected: boolean, session: string | undefined): LoginState {
  if (rejected) return { authHalted: true, session: loaded.session };
  return session === undefined ? loaded : { authHalted: false, session };
}

async function syncUnderLogin(
  tx: LoginTransaction,
  depots: DepotStore,
  depotKeys: readonly string[],
  reader: DepotReader,
): Promise<DepotSyncResult> {
  if (tx.interrupted) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
  if (tx.state.authHalted) return { kind: 'authHalted' };
  await tx.openJournal();
  const outcomes: DepotOutcome[] = [];
  let reading = true;
  let rejected = false;
  for (const depotKey of depotKeys) {
    if (!reading) {
      outcomes.push({ depotKey, result: { kind: 'notRead' } });
      continue;
    }
    const read = decodeRead(await reader.readDepot(depotKey, tx.state.session ?? undefined));
    const outcome = await readAndSave(depots, depotKey, read);
    outcomes.push(outcome);
    const { result } = outcome;
    rejected = result.kind === 'failed' && result.authRejected;
    reading = !rejected && continuesAfter(result);
  }
  await tx.commit(nextState(tx.state, rejected, reader.session()));
  return { kind: 'synced', depots: outcomes };
}

export function syncDepots(
  logins: LoginStore,
  depots: DepotStore,
  loginKey: string,
  depotKeys: readonly string[],
  reader: DepotReader,
): Promise<DepotSyncResult> {
  return logins.withLogin<DepotSyncResult>(loginKey, (tx) => syncUnderLogin(tx, depots, depotKeys, reader));
}

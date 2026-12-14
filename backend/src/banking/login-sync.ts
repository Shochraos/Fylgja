import type { BankStore, LoginTransaction } from './account-store';
import type { FailureReason, ReadResult, ReadWindow } from './fints/types';
import { type SyncResult, syncAccount } from './sync';

export interface LoginReader {
  readAccount(accountKey: string, window: ReadWindow, previousSession?: string): Promise<ReadResult>;
  session(): string | undefined;
}

export interface AccountRead {
  readonly accountKey: string;
  readonly from: string;
  readonly to: string;
}

export type AccountOutcome =
  | { readonly accountKey: string; readonly result: SyncResult }
  | { readonly accountKey: string; readonly result: { readonly kind: 'notRead' } };

export type LoginSyncResult =
  | { readonly kind: 'synced'; readonly accounts: readonly AccountOutcome[] }
  | { readonly kind: 'busy' }
  | { readonly kind: 'failed'; readonly reason: FailureReason }
  | { readonly kind: 'recoveryRequired'; readonly reason: 'interruptedRun' }
  | { readonly kind: 'authHalted' };

export const accountScopedReasons: ReadonlySet<FailureReason> = new Set<FailureReason>([
  'windowSkipsCheckpoint',
  'accountNotFound',
  'accountNotSupported',
  'ordersUnavailable',
  'lookbackExceeded',
  'statementAccountMismatch',
  'statementSequenceBroken',
  'statementUnbalanced',
  'statementEndNotCovered',
  'statementUnreadable',
  'bookingInvalid',
  'bookingOutsideWindow',
  'balanceInvalid',
  'balanceBeforeWindowEnd',
  'pendingInvalid',
  'pendingIncomplete',
  'readResultInvalid',
  'committedBookingMissing',
  'referenceReused',
  'deliveryFailed',
]);

export function continuesAfter(result: SyncResult): boolean {
  switch (result.kind) {
    case 'complete':
      return true;
    case 'incomplete':
    case 'failed':
    case 'ambiguous':
    case 'deliveryFailed':
      return accountScopedReasons.has(result.reason);
    default:
      return false;
  }
}

async function syncAccounts(store: BankStore, reads: readonly AccountRead[], reader: LoginReader): Promise<AccountOutcome[]> {
  const outcomes: AccountOutcome[] = [];
  let reading = true;
  for (const { accountKey, from, to } of reads) {
    if (!reading) {
      outcomes.push({ accountKey, result: { kind: 'notRead' } });
      continue;
    }
    const result = await syncAccount(store, { accountKey, from, to }, (window, session) => reader.readAccount(accountKey, window, session));
    outcomes.push({ accountKey, result });
    reading = continuesAfter(result);
  }
  return outcomes;
}

async function syncUnderLogin(
  store: BankStore,
  tx: LoginTransaction,
  reads: readonly AccountRead[],
  reader: LoginReader,
): Promise<LoginSyncResult> {
  if (tx.interrupted) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
  if (tx.state.authHalted) return { kind: 'authHalted' };
  const accounts = await syncAccounts(store, reads, reader);
  const session = reader.session();
  if (session !== undefined && !accounts.some(({ result }) => result.kind === 'authHalted')) {
    try {
      await tx.saveSession(session);
    } catch {}
  }
  return { kind: 'synced', accounts };
}

export function syncLogin(
  store: BankStore,
  loginKey: string,
  reads: readonly AccountRead[],
  reader: LoginReader,
): Promise<LoginSyncResult> {
  return store.withLogin<LoginSyncResult>(loginKey, (tx) => syncUnderLogin(store, tx, reads, reader));
}

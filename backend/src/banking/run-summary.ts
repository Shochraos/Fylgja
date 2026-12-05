import { type DepotOutcome, type DepotSyncResult, depotScopedReasons } from './depot-sync';
import type { FailureReason } from './fints/types';
import type { LoginListResult } from './login-listing';
import { type AccountOutcome, accountScopedReasons, type LoginSyncResult } from './login-sync';

export type RunResult =
  | 'complete'
  | 'partial'
  | 'actionRequired'
  | 'authHalted'
  | 'recoveryRequired'
  | 'busy'
  | 'failed'
  | 'credentialsMissing'
  | 'credentialsUnreadable'
  | 'bankAccessUnconfigured';

export interface RunSummary {
  readonly result: RunResult;
  readonly reason: FailureReason | null;
  readonly approvalRequested: boolean;
}

type SummarizedResult = 'complete' | 'partial' | 'actionRequired' | 'authHalted' | 'recoveryRequired' | 'busy' | 'failed';

interface Outcome {
  readonly result: SummarizedResult;
  readonly reason: FailureReason | null;
}

const precedence: readonly SummarizedResult[] = ['actionRequired', 'authHalted', 'recoveryRequired', 'busy', 'failed', 'partial'];

function outcome(result: SummarizedResult, reason: FailureReason | null = null): Outcome {
  return { result, reason };
}

function itemFailure(reason: FailureReason, itemScopedReasons: ReadonlySet<FailureReason>): Outcome {
  return outcome(itemScopedReasons.has(reason) ? 'partial' : 'failed', reason);
}

function accountOutcome({ result }: AccountOutcome): Outcome {
  switch (result.kind) {
    case 'complete':
      return outcome('complete');
    case 'actionRequired':
      return outcome('actionRequired', result.reason);
    case 'authHalted':
      return outcome('authHalted', result.reason);
    case 'recoveryRequired':
      return outcome('recoveryRequired', result.reason);
    case 'busy':
      return outcome('busy');
    case 'incomplete':
    case 'failed':
    case 'ambiguous':
    case 'deliveryFailed':
      return itemFailure(result.reason, accountScopedReasons);
    case 'notRead':
      return outcome('partial');
  }
}

function depotOutcome({ result }: DepotOutcome): Outcome {
  switch (result.kind) {
    case 'saved':
      return outcome('complete');
    case 'actionRequired':
      return outcome('actionRequired', result.reason);
    case 'failed':
      return result.authRejected ? outcome('authHalted', result.reason) : itemFailure(result.reason, depotScopedReasons);
    case 'incomplete':
      return itemFailure(result.reason, depotScopedReasons);
    case 'deliveryFailed':
      return outcome('partial', result.reason);
    case 'notRead':
      return outcome('partial');
  }
}

function loginSyncOutcomes(accounts: LoginSyncResult): readonly Outcome[] {
  switch (accounts.kind) {
    case 'synced':
      return accounts.accounts.map(accountOutcome);
    case 'busy':
      return [outcome('busy')];
    case 'failed':
      return [outcome('failed', accounts.reason)];
    case 'recoveryRequired':
      return [outcome('recoveryRequired', accounts.reason)];
    case 'authHalted':
      return [outcome('authHalted')];
  }
}

function depotSyncOutcomes(depots: DepotSyncResult | undefined): readonly Outcome[] {
  if (depots === undefined) return [];
  switch (depots.kind) {
    case 'synced':
      return depots.depots.map(depotOutcome);
    case 'busy':
      return [outcome('busy')];
    case 'failed':
      return [outcome('failed', depots.reason)];
    case 'recoveryRequired':
      return [outcome('recoveryRequired', depots.reason)];
    case 'authHalted':
      return [outcome('authHalted')];
  }
}

function listingOutcome(listing: LoginListResult<unknown>): Outcome {
  switch (listing.kind) {
    case 'listed':
      return outcome('complete');
    case 'actionRequired':
      return outcome('actionRequired', listing.reason);
    case 'authHalted':
      return outcome('authHalted', listing.reason);
    case 'recoveryRequired':
      return outcome('recoveryRequired', listing.reason);
    case 'busy':
      return outcome('busy');
    case 'failed':
      return outcome('failed', listing.reason);
  }
}

function summarize(outcomes: readonly Outcome[]): RunSummary {
  for (const result of precedence) {
    const matching = outcomes.filter((candidate) => candidate.result === result);
    if (matching.length === 0) continue;
    const reason = matching.find((candidate) => candidate.reason !== null)?.reason ?? null;
    return { result, reason, approvalRequested: result === 'actionRequired' };
  }
  return { result: 'complete', reason: null, approvalRequested: false };
}

export function summarizeSync(accounts: LoginSyncResult, depots: DepotSyncResult | undefined): RunSummary {
  return summarize([...loginSyncOutcomes(accounts), ...depotSyncOutcomes(depots)]);
}

export function summarizeListing(result: LoginListResult<unknown>): RunSummary {
  return summarize([listingOutcome(result)]);
}

import { type DepotOutcome, type DepotSyncResult, continuesAfter as depotContinuesAfter } from './depot-sync';
import type { FailureReason } from './fints/types';
import type { LoginListResult } from './login-listing';
import { type AccountOutcome, continuesAfter as accountContinuesAfter, type LoginSyncResult } from './login-sync';

export const runResults = [
  'complete',
  'partial',
  'actionRequired',
  'authHalted',
  'recoveryRequired',
  'busy',
  'failed',
  'credentialsMissing',
  'credentialsUnreadable',
  'bankAccessUnconfigured',
] as const;

export type RunResult = (typeof runResults)[number];

export interface RunSummary {
  readonly result: RunResult;
  readonly reason: FailureReason | null;
  readonly approvalRequested: boolean;
}

type SummarizedResult = Exclude<RunResult, 'credentialsMissing' | 'credentialsUnreadable' | 'bankAccessUnconfigured'>;

interface Outcome {
  readonly result: SummarizedResult;
  readonly reason: FailureReason | null;
}

const precedence: readonly SummarizedResult[] = ['actionRequired', 'authHalted', 'recoveryRequired', 'busy', 'failed', 'partial'];

function outcome(result: SummarizedResult, reason: FailureReason | null): Outcome {
  return { result, reason };
}

function itemFailure(reason: FailureReason, continuesWithNextItem: boolean): Outcome {
  return outcome(continuesWithNextItem ? 'partial' : 'failed', reason);
}

function accountOutcome({ result }: AccountOutcome): Outcome {
  switch (result.kind) {
    case 'complete':
      return outcome('complete', null);
    case 'actionRequired':
      return outcome('actionRequired', result.reason);
    case 'authHalted':
      return outcome('authHalted', result.reason ?? null);
    case 'recoveryRequired':
      return outcome('recoveryRequired', result.reason);
    case 'busy':
      return outcome('busy', null);
    case 'incomplete':
    case 'failed':
    case 'ambiguous':
    case 'deliveryFailed':
      return itemFailure(result.reason, accountContinuesAfter(result));
    case 'notRead':
      return outcome('partial', null);
  }
}

function depotOutcome({ result }: DepotOutcome): Outcome {
  switch (result.kind) {
    case 'saved':
      return outcome('complete', null);
    case 'actionRequired':
      return outcome('actionRequired', result.reason);
    case 'failed':
      return result.authRejected ? outcome('authHalted', result.reason) : itemFailure(result.reason, depotContinuesAfter(result));
    case 'incomplete':
    case 'deliveryFailed':
      return itemFailure(result.reason, depotContinuesAfter(result));
    case 'notRead':
      return outcome('partial', null);
  }
}

function loginSyncOutcomes(accounts: LoginSyncResult): readonly Outcome[] {
  switch (accounts.kind) {
    case 'synced':
      return accounts.accounts.map(accountOutcome);
    case 'busy':
      return [outcome('busy', null)];
    case 'failed':
      return [outcome('failed', accounts.reason)];
    case 'recoveryRequired':
      return [outcome('recoveryRequired', accounts.reason)];
    case 'authHalted':
      return [outcome('authHalted', null)];
  }
}

function depotSyncOutcomes(depots: DepotSyncResult | undefined): readonly Outcome[] {
  if (depots === undefined) return [];
  switch (depots.kind) {
    case 'synced':
      return depots.depots.map(depotOutcome);
    case 'busy':
      return [outcome('busy', null)];
    case 'failed':
      return [outcome('failed', depots.reason)];
    case 'recoveryRequired':
      return [outcome('recoveryRequired', depots.reason)];
    case 'authHalted':
      return [outcome('authHalted', null)];
  }
}

function listingOutcome(listing: LoginListResult<unknown>): Outcome {
  switch (listing.kind) {
    case 'listed':
      return outcome('complete', null);
    case 'actionRequired':
      return outcome('actionRequired', listing.reason);
    case 'authHalted':
      return outcome('authHalted', listing.reason ?? null);
    case 'recoveryRequired':
      return outcome('recoveryRequired', listing.reason);
    case 'busy':
      return outcome('busy', null);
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

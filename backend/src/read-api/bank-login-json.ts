import type { RunResult } from '../banking/run-summary';
import type { LastRun, LoginState, TrackedAccount, TrackedDepot } from '../storage/postgres-bank-logins';
import type { RunningRun } from '../sync-jobs/login-runner';
import { timestamp } from './read-json';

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
] as const satisfies readonly RunResult[];

export const accountKinds = ['checking', 'savings', 'creditCard'] as const;

function oneOf<T extends string>(values: readonly T[], value: string | null): T | null {
  return values.find((candidate) => candidate === value) ?? null;
}

function runJson(running: RunningRun | undefined) {
  return running === undefined ? null : { kind: running.kind, startedAt: running.startedAt.toISOString() };
}

function lastRunJson(lastRun: LastRun | null) {
  if (lastRun === null) return null;
  return {
    kind: lastRun.kind,
    startedAt: lastRun.startedAt.toISOString(),
    finishedAt: timestamp(lastRun.finishedAt),
    result: oneOf(runResults, lastRun.result),
    reason: lastRun.reason,
  };
}

function trackedAccountJson(account: TrackedAccount) {
  const { id, displayName, iban, kind, through, lastResult, lastReason } = account;
  return { id, displayName, iban, kind: oneOf(accountKinds, kind), through, lastResult, lastReason };
}

function trackedDepotJson(depot: TrackedDepot) {
  const { id, displayName, depotNumber, through, lastResult, lastReason } = depot;
  return { id, displayName, depotNumber, through, lastResult, lastReason };
}

export function bankLoginJson(state: LoginState, running: RunningRun | undefined) {
  return {
    id: state.id,
    bank: 'ing' as const,
    label: state.label,
    credentials: state.credentials,
    authHalted: state.authHalted,
    approvalNeededSince: timestamp(state.approvalNeededSince),
    interrupted: state.interrupted,
    run: runJson(running),
    lastRun: lastRunJson(state.lastRun),
    accounts: state.accounts.map(trackedAccountJson),
    depots: state.depots.map(trackedDepotJson),
  };
}

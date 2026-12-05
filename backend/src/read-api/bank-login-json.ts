import { ingBankCode } from '../banking/fints/ing-account-match';
import type { LastRun, LoginState, TrackedAccount, TrackedDepot } from '../storage/postgres-bank-logins';
import type { RunningRun } from '../sync-jobs/login-runner';

function timestamp(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function isIngLogin(state: Pick<LoginState, 'bankCode'>): boolean {
  return state.bankCode === ingBankCode;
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
    result: lastRun.result,
    reason: lastRun.reason,
  };
}

function trackedAccountJson(account: TrackedAccount) {
  const { id, displayName, iban, kind, through, lastResult, lastReason } = account;
  return { id, displayName, iban, kind, through, lastResult, lastReason };
}

function trackedDepotJson(depot: TrackedDepot) {
  const { id, displayName, depotNumber, through, lastResult, lastReason } = depot;
  return { id, displayName, depotNumber, through, lastResult, lastReason };
}

export function bankLoginJson(state: LoginState, running: RunningRun | undefined) {
  if (!isIngLogin(state)) return undefined;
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

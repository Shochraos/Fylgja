import { ingBankCode } from '../banking/fints/ing-account-match';
import type { RunKind } from '../banking/run-kind';
import type { LastRun, LoginState, TrackedAccount, TrackedDepot } from '../storage/postgres-bank-logins';

function timestamp(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function isIngLogin(state: Pick<LoginState, 'bankCode'>): boolean {
  return state.bankCode === ingBankCode;
}

function runJson(running: RunKind | undefined, lastRun: LastRun | null) {
  if (running === undefined) return null;
  const recorded = lastRun !== null && lastRun.kind === running && lastRun.finishedAt === null;
  return { kind: running, startedAt: recorded ? lastRun.startedAt.toISOString() : null };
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

export function bankLoginJson(state: LoginState, running: RunKind | undefined) {
  if (!isIngLogin(state)) return undefined;
  return {
    id: state.id,
    bank: 'ing' as const,
    label: state.label,
    credentials: state.credentials,
    authHalted: state.authHalted,
    approvalNeededSince: timestamp(state.approvalNeededSince),
    interrupted: state.interrupted,
    run: runJson(running, state.lastRun),
    lastRun: lastRunJson(state.lastRun),
    accounts: state.accounts.map(trackedAccountJson),
    depots: state.depots.map(trackedDepotJson),
  };
}

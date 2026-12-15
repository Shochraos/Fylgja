import { accountKindOf } from '../banking/account-kind';
import { runResults } from '../banking/run-summary';
import { webSignIn } from '../banking/web-sign-in';
import type { LastRun, LoginState, TrackedAccount, TrackedDepot } from '../storage/postgres-bank-logins';
import type { RunningRun } from '../sync-jobs/login-runner';
import { formatClockTime } from '../sync-jobs/sync-time';
import { webSignInRuleFor } from '../sync-jobs/web-sign-in-rules';
import { timestamp } from './read-json';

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

function webSignInJson(state: LoginState, now: Date) {
  const rule = webSignInRuleFor(state.bankCode);
  if (rule === undefined) return null;
  const { confirmedAt, dueAt, status } = webSignIn(state.webSignInConfirmedAt, rule, now);
  return { confirmedAt: timestamp(confirmedAt), dueAt: timestamp(dueAt), status };
}

function trackedAccountJson(account: TrackedAccount) {
  const { id, displayName, iban, kind, through, lastResult, lastReason } = account;
  return { id, displayName, iban, kind: accountKindOf(kind), through, lastResult, lastReason };
}

function trackedDepotJson(depot: TrackedDepot) {
  const { id, displayName, depotNumber, through, lastResult, lastReason } = depot;
  return { id, displayName, depotNumber, through, lastResult, lastReason };
}

export function bankLoginJson(state: LoginState, running: RunningRun | undefined, now: Date) {
  return {
    id: state.id,
    bank: 'ing' as const,
    label: state.label,
    credentials: state.credentials,
    authHalted: state.authHalted,
    approvalNeededSince: timestamp(state.approvalNeededSince),
    webSignIn: webSignInJson(state, now),
    interrupted: running === undefined && state.interrupted,
    run: runJson(running),
    lastRun: lastRunJson(state.lastRun),
    accounts: state.accounts.map(trackedAccountJson),
    depots: state.depots.map(trackedDepotJson),
    sync: { enabled: state.sync.enabled, time: formatClockTime(state.sync.time) },
  };
}

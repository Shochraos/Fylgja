import type { InferResponseType } from 'hono/client';
import type { Api } from './api';
import { formatRelative } from './format';

// Which of the mockup's bank sync states a bank login is in, its label, and the
// one-line summary of all logins that the header and the sidebar show.

export type BankLogin = InferResponseType<Api['api']['bank-logins']['$get'], 200>['logins'][number];

export type SyncState = 'synced' | 'syncing' | 'approvalNeeded' | 'failed' | 'neverSynced';

export interface LoginSyncState {
  readonly state: SyncState;
  /** When the state began, where the login says so. */
  readonly since: string | null;
}

/**
 * The sync state of one login. The first matching row wins: a running run, a
 * halted login, a pending approval or overdue web sign-in, missing or unreadable
 * credentials, an interrupted run, then the last run's result. `now` is not
 * needed for the state itself; the label measures from it.
 */
export function syncStateOf(login: BankLogin, _now: Date): LoginSyncState {
  if (login.run !== null) return { state: 'syncing', since: login.run.startedAt };
  if (login.authHalted) return { state: 'failed', since: null };
  if (login.approvalNeededSince !== null) return { state: 'approvalNeeded', since: login.approvalNeededSince };
  if (login.webSignIn?.status === 'overdue') return { state: 'approvalNeeded', since: null };
  if (login.credentials !== 'stored') return { state: 'failed', since: null };
  if (login.interrupted) return { state: 'failed', since: null };
  if (login.lastRun === null) return { state: 'neverSynced', since: null };
  if (login.lastRun.result === 'complete') return { state: 'synced', since: login.lastRun.finishedAt };
  if (login.lastRun.result === 'actionRequired') return { state: 'approvalNeeded', since: null };
  return { state: 'failed', since: null };
}

/** The text a login's state reads as: "Synced 12 minutes ago", "Approval needed", … */
export function syncLabelOf({ state, since }: LoginSyncState, now: Date, locale: string): string {
  switch (state) {
    case 'synced':
      return since === null ? 'Synced' : `Synced ${formatRelative(since, now, locale)}`;
    case 'syncing':
      return 'Syncing';
    case 'approvalNeeded':
      return 'Approval needed';
    case 'failed':
      return 'Sync failed';
    case 'neverSynced':
      return 'Never synced';
  }
}

export interface SyncSummary {
  /** The state that needs attention first; `none` without any bank login. */
  readonly tone: SyncState | 'none';
  readonly text: string;
}

const attentionOrder: readonly SyncState[] = ['failed', 'approvalNeeded', 'syncing', 'neverSynced', 'synced'];

function banks(count: number): string {
  return count === 1 ? '1 bank' : `${count} banks`;
}

const summaryText: Record<SyncState, (count: number, total: number) => string> = {
  failed: (count) => `${banks(count)} failed to sync`,
  approvalNeeded: (count) => `${banks(count)} ${count === 1 ? 'needs' : 'need'} approval`,
  syncing: () => 'Syncing',
  neverSynced: (count) => `${banks(count)} never synced`,
  synced: (_count, total) => (total === 1 ? 'Bank synced' : 'All banks synced'),
};

/** One line for all logins, led by the state that needs attention first. */
export function syncSummaryOf(states: readonly LoginSyncState[]): SyncSummary {
  for (const tone of attentionOrder) {
    const count = states.filter(({ state }) => state === tone).length;
    if (count > 0) return { tone, text: summaryText[tone](count, states.length) };
  }
  return { tone: 'none', text: 'No bank connected' };
}

/** The newest finish time of any login's last run, for "Last sync …". */
export function lastSyncOf(logins: readonly BankLogin[]): string | null {
  let newest: string | null = null;
  for (const { lastRun } of logins) {
    const finished = lastRun?.finishedAt ?? null;
    if (finished !== null && (newest === null || Date.parse(finished) > Date.parse(newest))) newest = finished;
  }
  return newest;
}

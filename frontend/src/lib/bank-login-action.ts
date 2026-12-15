import { formatInstantDay } from './format';
import type { BankLogin } from './sync-state';

// What a bank login asks of its holder next: the one action its row offers,
// how the sign-in dialog reads for it, and the lines about its automatic sync
// and its online-banking sign-in.

export type PrimaryAction = 'none' | 'signIn' | 'addLogin' | 'recover' | 'syncNow' | 'chooseAccounts';

/** Whether the bank must see the holder sign in to online banking before the next sync. */
function needsSignIn(login: BankLogin): boolean {
  const webSignIn = login.webSignIn?.status;
  return login.authHalted || login.approvalNeededSince !== null || webSignIn === 'dueSoon' || webSignIn === 'overdue';
}

/**
 * The row's primary action. The first matching row wins: a running run, a
 * sign-in the bank waits for, missing or unreadable credentials, an
 * interrupted run, no tracked accounts or depots, and otherwise Sync now.
 */
export function primaryActionOf(login: BankLogin): PrimaryAction {
  if (login.run !== null) return 'none';
  if (needsSignIn(login)) return 'signIn';
  if (login.credentials !== 'stored') return 'addLogin';
  if (login.interrupted) return 'recover';
  if (login.accounts.length === 0 && login.depots.length === 0) return 'chooseAccounts';
  return 'syncNow';
}

/**
 * How the sign-in dialog ends: `done` confirms the online-banking sign-in
 * (`POST …/web-sign-in`); `approval` only syncs again, because Done does not
 * clear a pending approval. A halt or an interrupted run needs Done even when
 * an approval is pending too.
 */
export type SignInStep = 'done' | 'approval';

export function signInStepOf(login: BankLogin): SignInStep {
  if (login.authHalted || login.interrupted) return 'done';
  return login.approvalNeededSince === null ? 'done' : 'approval';
}

/** "Automatic sync at 06:00", "Automatic sync off", or paused while the bank waits for the holder. */
export function automaticSyncLineOf(login: BankLogin): string {
  if (!login.sync.enabled) return 'Automatic sync off';
  if (login.authHalted || login.approvalNeededSince !== null || login.interrupted) return 'Automatic sync paused until you sign in';
  return `Automatic sync at ${login.sync.time}`;
}

/** "Sign in to ING by 16 Dec 2026" while the 90-day sign-in is due soon, "ING sign-in overdue since …" once it is late. */
export function webSignInLineOf(login: BankLogin, locale: string): string | null {
  const dueAt = login.webSignIn?.dueAt ?? null;
  if (dueAt === null) return null;
  switch (login.webSignIn?.status) {
    case 'dueSoon':
      return `Sign in to ING by ${formatInstantDay(dueAt, locale)}`;
    case 'overdue':
      return `ING sign-in overdue since ${formatInstantDay(dueAt, locale)}`;
    default:
      return null;
  }
}

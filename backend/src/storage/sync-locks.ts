import { type SQL, sql } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import type { Transaction } from './database';

export function loginLockQuery(loginId: string): SQL {
  return sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker-login:' || login_key, 0)) as locked
            from bank_logins where id = ${loginId}`;
}

export function accountLockQuery(accountId: string): SQL {
  return sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker:' || account_key, 0)) as locked
            from accounts where id = ${accountId}`;
}

export function trackingLockQuery(userId: string): SQL {
  return sql`select pg_advisory_xact_lock(hashtextextended(${`finance-tracker-tracking:${userId.toLowerCase()}`}, 0))`;
}

export type TryLock = 'locked' | 'busy' | 'gone';

async function tryRowLock(tx: Transaction, query: SQL): Promise<TryLock> {
  const rows = (await tx.execute(query)) as unknown as readonly { locked: unknown }[];
  requireValid(rows.length <= 1, 'stateUnreadable');
  if (rows.length === 0) return 'gone';
  return rows[0]?.locked === true ? 'locked' : 'busy';
}

export function tryLoginLock(tx: Transaction, loginId: string): Promise<TryLock> {
  return tryRowLock(tx, loginLockQuery(loginId));
}

export function tryAccountLock(tx: Transaction, accountId: string): Promise<TryLock> {
  return tryRowLock(tx, accountLockQuery(accountId));
}

export async function tryAdvisoryXactLock(tx: Transaction, query: SQL): Promise<boolean> {
  const rows = (await tx.execute(query)) as unknown as readonly { locked: unknown }[];
  requireValid(rows.length === 1, 'stateUnreadable');
  return rows[0]?.locked === true;
}

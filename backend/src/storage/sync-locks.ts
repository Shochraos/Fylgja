import { type SQL, sql } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import type { Transaction } from './postgres-login-rows';

export function loginLockQuery(loginId: string): SQL {
  return sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker-login:' || login_key, 0)) as locked
            from bank_logins where id = ${loginId}`;
}

export function accountLockQuery(accountId: string): SQL {
  return sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker:' || account_key, 0)) as locked
            from accounts where id = ${accountId}`;
}

export async function tryAdvisoryXactLock(tx: Transaction, query: SQL): Promise<boolean> {
  const rows = (await tx.execute(query)) as unknown as readonly { locked: unknown }[];
  requireValid(rows.length === 1, 'stateUnreadable');
  return rows[0]?.locked === true;
}

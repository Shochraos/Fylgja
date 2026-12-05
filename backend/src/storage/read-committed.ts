import { sql } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import type { Transaction } from './database';

export async function requireReadCommitted(tx: Transaction): Promise<void> {
  const rows = (await tx.execute(sql`select current_setting('transaction_isolation') as level`)) as unknown as readonly {
    level: unknown;
  }[];
  requireValid(rows.length === 1 && rows[0]?.level === 'read committed', 'stateWriteFailed');
}

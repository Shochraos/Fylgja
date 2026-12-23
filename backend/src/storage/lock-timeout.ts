import { sql } from 'drizzle-orm';
import type { Transaction } from './database';

/** How long the store of a model run waits for a lock unless it is told otherwise. */
export const runLockTimeoutMs = 10_000;

export interface LockTimeoutOptions {
  readonly lockTimeoutMs?: number;
}

/** Makes the transaction fail when it waits longer than this for a lock. The runs of all users go one after another, so none may wait for one locked row. */
export async function limitLockWaits(tx: Transaction, timeoutMs: number): Promise<void> {
  await tx.execute(sql`select set_config('lock_timeout', ${`${timeoutMs}ms`}, true)`);
}

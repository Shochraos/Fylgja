import { eq } from 'drizzle-orm';
import type { Database, Transaction } from './database';
import { requireReadCommitted } from './read-committed';
import { bankLogins } from './schema';
import { tryLoginLock } from './sync-locks';
import { isStoredUuid } from './uuid-text';

export type ConfirmWebSignInResult = 'confirmed' | 'notFound' | 'syncRunning';

async function confirmInTransaction(tx: Transaction, loginId: string, at: Date): Promise<ConfirmWebSignInResult> {
  await requireReadCommitted(tx);
  const [present] = await tx.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.id, loginId));
  if (present === undefined) return 'notFound';
  const lock = await tryLoginLock(tx, present.id);
  if (lock === 'gone') return 'notFound';
  if (lock === 'busy') return 'syncRunning';
  const [login] = await tx.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.id, present.id)).for('update');
  if (login === undefined) return 'notFound';
  await tx.update(bankLogins).set({ webSignInConfirmedAt: at, authHalted: false, updatedAt: at }).where(eq(bankLogins.id, login.id));
  return 'confirmed';
}

export class PostgresWebSignIn {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async confirm(loginId: string, at: Date): Promise<ConfirmWebSignInResult> {
    if (!isStoredUuid(loginId)) return 'notFound';
    return this.#db.transaction((tx) => confirmInTransaction(tx, loginId, at), { isolationLevel: 'read committed' });
  }
}

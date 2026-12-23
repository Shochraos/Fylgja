import { and, eq } from 'drizzle-orm';
import type { RecurringChoice } from '../forecast/recurring-choices';
import type { Database, Transaction } from './database';
import { lockOwnedAccounts } from './postgres-owned-account-locks';
import { requireReadCommitted } from './read-committed';
import { recurringPaymentChoices } from './schema';
import { isUuid } from './uuid-text';

export interface ChosenPayment {
  readonly paymentId: string;
  readonly accountId: string;
  readonly choice: RecurringChoice;
}

const readCommitted = { isolationLevel: 'read committed' } as const;

/** The user's choices by payment ID, inside the caller's transaction. */
export async function recurringChoicesOf(tx: Transaction, userId: string): Promise<ReadonlyMap<string, RecurringChoice>> {
  const rows = await tx
    .select({ paymentId: recurringPaymentChoices.paymentId, choice: recurringPaymentChoices.choice })
    .from(recurringPaymentChoices)
    .where(eq(recurringPaymentChoices.userId, userId.toLowerCase()));
  return new Map(rows.map(({ paymentId, choice }) => [paymentId, choice]));
}

export class PostgresRecurringChoices {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** Stores the choice in place of an earlier one, while the user owns the payment's account. */
  async choose(
    rawUserId: string,
    { paymentId, accountId: rawAccountId, choice }: ChosenPayment,
  ): Promise<'done' | 'notFound' | 'userMissing'> {
    if (!isUuid(rawUserId)) return 'userMissing';
    if (!isUuid(rawAccountId)) return 'notFound';
    const [userId, accountId] = [rawUserId.toLowerCase(), rawAccountId.toLowerCase()];
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const owned = await lockOwnedAccounts(tx, userId, [accountId]);
      if (owned === undefined) return 'userMissing';
      if (!owned.has(accountId)) return 'notFound';
      await tx
        .insert(recurringPaymentChoices)
        .values({ userId, paymentId, accountId, choice })
        .onConflictDoUpdate({ target: [recurringPaymentChoices.userId, recurringPaymentChoices.paymentId], set: { accountId, choice } });
      return 'done';
    }, readCommitted);
  }

  async clear(userId: string, paymentId: string): Promise<'done' | 'notFound'> {
    if (!isUuid(userId)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const removed = await tx
        .delete(recurringPaymentChoices)
        .where(and(eq(recurringPaymentChoices.userId, userId.toLowerCase()), eq(recurringPaymentChoices.paymentId, paymentId)))
        .returning({ id: recurringPaymentChoices.paymentId });
      return removed.length === 0 ? 'notFound' : 'done';
    }, readCommitted);
  }
}

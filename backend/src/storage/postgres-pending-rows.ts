import { asc, eq } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import type { PendingEntry } from '../banking/fints/types';
import type { Transaction } from './postgres-login-rows';
import { pendingBookings } from './schema';

type PendingRow = Omit<typeof pendingBookings.$inferSelect, 'id' | 'accountId' | 'syncRunId'>;

function samePending(rows: readonly PendingRow[], pending: readonly PendingEntry[]): boolean {
  return (
    rows.length === pending.length &&
    pending.every((entry, index) => {
      const row = rows[index];
      return (
        row !== undefined &&
        row.position === index + 1 &&
        row.amountMinor === entry.amountMinor &&
        row.currency === entry.currency &&
        row.bookingDate === (entry.bookingDate ?? null) &&
        row.valueDate === (entry.valueDate ?? null) &&
        row.description === (entry.description ?? null) &&
        row.bankReference === (entry.bankReference ?? null)
      );
    })
  );
}

export async function replacePendingRows(
  tx: Transaction,
  accountId: string,
  runId: number,
  pending: readonly PendingEntry[],
): Promise<void> {
  await tx.delete(pendingBookings).where(eq(pendingBookings.accountId, accountId));
  if (pending.length > 0) {
    await tx.insert(pendingBookings).values(
      pending.map((entry, index) => ({
        accountId,
        syncRunId: runId,
        position: index + 1,
        bookingDate: entry.bookingDate ?? null,
        valueDate: entry.valueDate ?? null,
        amountMinor: entry.amountMinor,
        currency: entry.currency,
        description: entry.description ?? null,
        bankReference: entry.bankReference ?? null,
      })),
    );
  }
  const stored = await tx
    .select({
      position: pendingBookings.position,
      bookingDate: pendingBookings.bookingDate,
      valueDate: pendingBookings.valueDate,
      amountMinor: pendingBookings.amountMinor,
      currency: pendingBookings.currency,
      description: pendingBookings.description,
      bankReference: pendingBookings.bankReference,
    })
    .from(pendingBookings)
    .where(eq(pendingBookings.accountId, accountId))
    .orderBy(asc(pendingBookings.position));
  requireValid(samePending(stored, pending), 'stateWriteFailed');
}

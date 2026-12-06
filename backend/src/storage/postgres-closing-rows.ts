import { requireValid } from '../banking/fints/checks';
import type { ClosingBalance } from '../banking/fints/types';
import type { Transaction } from './database';
import { closingBalances } from './schema';

export async function insertClosingRow(tx: Transaction, accountId: string, runId: number, closing: ClosingBalance): Promise<void> {
  const stored = await tx
    .insert(closingBalances)
    .values({ accountId, syncRunId: runId, day: closing.day, amountMinor: closing.amountMinor, currency: closing.currency })
    .returning({
      accountId: closingBalances.accountId,
      syncRunId: closingBalances.syncRunId,
      day: closingBalances.day,
      amountMinor: closingBalances.amountMinor,
      currency: closingBalances.currency,
    });
  const [row] = stored;
  requireValid(
    stored.length === 1 &&
      row !== undefined &&
      row.accountId === accountId &&
      row.syncRunId === runId &&
      row.day === closing.day &&
      row.amountMinor === closing.amountMinor &&
      row.currency === closing.currency,
    'stateWriteFailed',
  );
}

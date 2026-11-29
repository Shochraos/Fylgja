import { chmod } from 'node:fs/promises';
import type { ReadAccount } from '../../src/banking/fints/types';
import { LocalStateStore } from '../../src/banking/state-store';
import type { SyncedBooking } from '../../src/banking/sync';
import { syncAccount } from '../../src/banking/sync';

export const retryWindow = { accountKey: 'synthetic-fresh-process', from: '2026-01-01', to: '2026-01-31' };
export const retryText = {
  first: { description: 'original first', bankReference: 'reference-first' },
  second: { description: 'original second', bankReference: 'reference-second' },
  edit: { description: 'edited first', bankReference: 'reference-edited' },
  third: { description: 'new third', bankReference: 'reference-third' },
};
export type RetryMode = 'initial' | 'delivery-failure' | 'checkpoint-failure' | 'retry';
type Row = Pick<SyncedBooking, 'id' | 'description' | 'bankReference'>;
export interface RetryReceipt {
  readonly kind: string;
  readonly reason?: string;
  readonly added?: number;
  readonly batches: readonly { readonly bookings: readonly Row[]; readonly newBookings: readonly Row[] }[];
}

function row({ id, description, bankReference }: SyncedBooking): Row {
  return {
    id,
    ...(description === undefined ? {} : { description }),
    ...(bankReference === undefined ? {} : { bankReference }),
  };
}

async function run(directory: string, mode: string): Promise<RetryReceipt> {
  const text = mode === 'initial' ? [retryText.first, retryText.second] : [retryText.second, retryText.edit, retryText.third];
  const reader: ReadAccount = async () => ({
    kind: 'complete',
    session: 'synthetic-session',
    balance: { kind: 'booked', amountMinor: 0n, currency: 'EUR', observedAt: '2026-01-31T10:00:00Z' },
    bookings: text.map((booking) => ({
      ...booking,
      bookingDate: '2026-01-18',
      valueDate: '2026-01-19',
      amountMinor: -550n,
      currency: 'EUR',
      entryStatus: 'booked',
    })),
  });
  const batches: { bookings: Row[]; newBookings: Row[] }[] = [];
  const result = await syncAccount(new LocalStateStore(directory), retryWindow, reader, async ({ bookings, newBookings }) => {
    batches.push({ bookings: bookings.map(row), newBookings: newBookings.map(row) });
    if (mode === 'delivery-failure') throw new Error('Synthetic delivery failure');
    if (mode === 'checkpoint-failure') await chmod(directory, 0o500);
  });
  return {
    kind: result.kind,
    batches,
    ...(result.kind === 'complete' ? { added: result.added } : 'reason' in result ? { reason: result.reason } : {}),
  };
}

if (import.meta.main) {
  const [, , directory, mode] = process.argv;
  if (!directory || !mode) throw new Error('Missing test fixture options');
  console.log(JSON.stringify(await run(directory, mode)));
}

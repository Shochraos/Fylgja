import { detectionSince, detectRecurring } from '../forecast/recurring-payments';
import type { PostgresForecastReads } from '../storage/postgres-forecast-reads';
import { isHistoryAccount } from './cash-accounts';

type Snapshots = Pick<PostgresForecastReads, 'snapshot'>;

/** The account of a monthly payment that a forecast of the user lists today, in whichever of their currencies. */
export async function listedPaymentAccount(
  snapshots: Snapshots,
  userId: string,
  paymentId: string,
  today: string,
): Promise<string | undefined> {
  const { accounts, bookings, choices } = await snapshots.snapshot(userId, detectionSince(today));
  for (const currency of new Set(accounts.filter(isHistoryAccount).map((account) => account.currency))) {
    const inCurrency = bookings.filter((booking) => booking.currency === currency);
    const listed = detectRecurring(inCurrency, today, choices).find(({ id }) => id === paymentId);
    if (listed !== undefined) return listed.accountId;
  }
  return undefined;
}

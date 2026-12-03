import { bookingId, bookingMatchKey } from '../src/banking/booking-identity';
import type { Booking } from '../src/banking/fints/types';

const bookings: readonly Booking[] = [
  {
    bookingDate: '2026-01-05',
    valueDate: '2026-01-05',
    amountMinor: -450n,
    currency: 'EUR',
    entryStatus: 'booked',
    description: 'Synthetic coffee',
  },
  { bookingDate: '2026-01-20', valueDate: '2026-01-20', amountMinor: 250000n, currency: 'EUR', entryStatus: 'booked' },
];

export function syntheticBookingsFile(accountKey: string): string {
  const rows = bookings.map((booking) => ({
    id: bookingId(accountKey, bookingMatchKey(booking), 1),
    bookingDate: booking.bookingDate,
    valueDate: booking.valueDate,
    amountMinor: booking.amountMinor.toString(),
    currency: booking.currency,
    ...(booking.description === undefined ? {} : { description: booking.description }),
  }));
  const balance = { amountMinor: '249550', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' };
  return `${JSON.stringify({ version: 1, accountKey, balance, bookings: rows }, null, 2)}\n`;
}

if (import.meta.main) {
  const accountKey = process.env.FINANCE_TRACKER_ACCOUNT_KEY;
  if (accountKey === undefined || accountKey === '') {
    process.stderr.write('Set FINANCE_TRACKER_ACCOUNT_KEY first.\n');
    process.exitCode = 2;
  } else {
    process.stdout.write(syntheticBookingsFile(accountKey));
  }
}

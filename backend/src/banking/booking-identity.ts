import type { BookingOccurrence } from './account-store';
import type { Booking } from './fints/types';
import { stateDigest } from './state-values';

export function bookingMatchKey({ bookingDate, valueDate, amountMinor, currency }: Booking): string {
  return stateDigest(['booking', bookingDate, valueDate, amountMinor.toString(), currency]);
}

export function bookingEvidence({ bankReference, description }: Booking): BookingOccurrence {
  return {
    text: stateDigest(['text', bankReference ?? null, description ?? null]),
    reference: bankReference ? stateDigest(['reference', bankReference]) : null,
  };
}

export function bookingId(accountKey: string, matchKey: string, occurrence: number): string {
  return stateDigest(['booking-id', accountKey, matchKey, occurrence]);
}

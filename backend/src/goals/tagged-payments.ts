import { questionOf } from '../payments/booking-question';
import { payeeKey, payeeName } from '../payments/payment-key';
import type { HandTag, RuleCandidate } from './goal-rule';

/** A booked booking that no goal has. */
export interface UntaggedBooking extends RuleCandidate {
  /** Whether the user has taken it off a goal. */
  readonly takenOff: boolean;
}

/** The bookings that the user tagged with the same texts, on whatever account and in whatever direction. */
interface TaggedPayment {
  newestDay: string;
  readonly sizes: Set<number>;
}

/** Amounts of the same bit length or the next one are up to four times apart. */
const nearSizes = 1;

/** What the user's own tags say about the bookings without one. */
export interface TaggedPayments {
  readonly hasPayee: (payee: string) => boolean;
  /** Whether the booking belongs to no goal, as far as one can tell from its having no tag. */
  readonly belongsToNone: (booking: UntaggedBooking, payee: string) => boolean;
}

type PaymentsByText = Map<string, TaggedPayment>;

/**
 * A booking that reads like a tagged one may only be waiting for its tag, or be the other side of a transfer. It belongs to
 * no goal when the user has passed over it, by tagging a newer one, and its amount is of another size than the tagged ones.
 * One from before its payee's first tag says nothing, because the goal did not exist then.
 */
export function taggedPayments(handTagged: readonly HandTag[]): TaggedPayments {
  const firstDays = new Map<string, string>();
  // By the payee's name first, because most bookings have one without a tag and their texts need no reading.
  const payments = new Map<string, PaymentsByText>();
  for (const tag of handTagged) {
    const payee = payeeKey(tag);
    if (payee === undefined) continue;
    const firstDay = firstDays.get(payee);
    if (firstDay === undefined || tag.day < firstDay) firstDays.set(payee, tag.day);
    const { text, size } = questionOf(tag);
    const byText: PaymentsByText = payments.get(payeeName(tag)) ?? new Map();
    payments.set(payeeName(tag), byText);
    const payment = byText.get(text);
    if (payment === undefined) byText.set(text, { newestDay: tag.day, sizes: new Set([size]) });
    else {
      payment.sizes.add(size);
      if (tag.day > payment.newestDay) payment.newestDay = tag.day;
    }
  }
  return {
    hasPayee: (payee) => firstDays.has(payee),
    belongsToNone: (booking, payee) => {
      if (booking.takenOff) return true;
      const firstDay = firstDays.get(payee);
      if (firstDay !== undefined && booking.day < firstDay) return false;
      const byText = payments.get(payeeName(booking));
      if (byText === undefined) return true;
      const { text, size } = questionOf(booking);
      const payment = byText.get(text);
      if (payment === undefined) return true;
      return booking.day <= payment.newestDay && [...payment.sizes].every((tagged) => Math.abs(tagged - size) > nearSizes);
    },
  };
}

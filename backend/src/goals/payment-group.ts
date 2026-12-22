import { type KeyedBooking, paymentKey } from '../payments/payment-key';

const minimumTags = 2;

/** The payment groups of which the user tagged two bookings or more to a goal, enough to recognise the next one. */
export function knownPaymentGroups<T extends KeyedBooking>(userTagged: readonly T[]): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();
  for (const booking of userTagged) {
    const group = paymentKey(booking);
    if (group === undefined) continue;
    const members = groups.get(group);
    if (members === undefined) groups.set(group, [booking]);
    else members.push(booking);
  }
  return new Map([...groups].filter(([, members]) => members.length >= minimumTags));
}

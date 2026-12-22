import { normalisedIdentity } from '../forecast/recurring-payments';

const minimumTags = 2;

export interface GroupedBooking {
  readonly accountId: string;
  readonly amountMinor: bigint;
  readonly counterparty: string | null;
  readonly description: string | null;
}

/** The payments a booking belongs with: its account, its sign and its normalised counterparty, else description. */
export function paymentGroup({ accountId, amountMinor, counterparty, description }: GroupedBooking): string | undefined {
  const identity = normalisedIdentity(counterparty ?? description ?? '');
  if (identity === '' || amountMinor === 0n) return undefined;
  return `${accountId}|${amountMinor > 0n ? '+' : '-'}|${identity}`;
}

/** Whether the bookings the user tagged to a goal hold two of one payment group, enough to recognise the next one. */
export function knowsPaymentGroup(userTagged: readonly GroupedBooking[]): boolean {
  const sizes = new Map<string, number>();
  for (const booking of userTagged) {
    const group = paymentGroup(booking);
    if (group !== undefined) sizes.set(group, (sizes.get(group) ?? 0) + 1);
  }
  return [...sizes.values()].some((size) => size >= minimumTags);
}

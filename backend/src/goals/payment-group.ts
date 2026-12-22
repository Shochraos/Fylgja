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

/** The payment groups of which the user tagged two bookings or more to a goal, enough to recognise the next one. */
export function knownPaymentGroups<T extends GroupedBooking>(userTagged: readonly T[]): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();
  for (const booking of userTagged) {
    const group = paymentGroup(booking);
    if (group === undefined) continue;
    const members = groups.get(group);
    if (members === undefined) groups.set(group, [booking]);
    else members.push(booking);
  }
  return new Map([...groups].filter(([, members]) => members.length >= minimumTags));
}

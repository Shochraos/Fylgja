const maxIdentityLength = 60;

/** What tells the payments of a booking from others. */
export interface KeyedBooking {
  readonly accountId: string;
  readonly amountMinor: bigint;
  readonly counterparty: string | null;
  readonly description: string | null;
}

export type PayeeBooking = Omit<KeyedBooking, 'accountId'>;

export function normalisedIdentity(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/\p{Nd}/gu, '')
    .replace(/[^\p{L}\p{M}\s]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return Array.from(words).slice(0, maxIdentityLength).join('');
}

/**
 * Whom a booking pays or is paid by, on whatever account: its sign and its normalised counterparty, else description. None
 * for an empty identity or a zero amount.
 */
export function payeeKey({ amountMinor, counterparty, description }: PayeeBooking): string | undefined {
  const identity = normalisedIdentity(counterparty ?? description ?? '');
  if (identity === '' || amountMinor === 0n) return undefined;
  return `${amountMinor > 0n ? '+' : '-'}|${identity}`;
}

/**
 * The payments a booking belongs with: its account and its payee. None without a payee. The forecast hashes this text into
 * the ids it answers, so it must not change.
 */
export function paymentKey(booking: KeyedBooking): string | undefined {
  const payee = payeeKey(booking);
  return payee === undefined ? undefined : `${booking.accountId}|${payee}`;
}

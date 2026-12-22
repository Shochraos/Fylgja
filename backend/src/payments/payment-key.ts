const maxIdentityLength = 60;

/** What tells the payments of a booking from others. */
export interface KeyedBooking {
  readonly accountId: string;
  readonly amountMinor: bigint;
  readonly counterparty: string | null;
  readonly description: string | null;
}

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
 * The payments a booking belongs with: its account, its sign and its normalised counterparty, else description. None for an
 * empty identity or a zero amount. The forecast hashes this text into the ids it answers, so it must not change.
 */
export function paymentKey({ accountId, amountMinor, counterparty, description }: KeyedBooking): string | undefined {
  const identity = normalisedIdentity(counterparty ?? description ?? '');
  if (identity === '' || amountMinor === 0n) return undefined;
  return `${accountId}|${amountMinor > 0n ? '+' : '-'}|${identity}`;
}

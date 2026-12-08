export type TrendAccountsCheck = { readonly ok: true } | { readonly reason: 'notFound' | 'viewOptionsInvalid' };

export function sameCurrency(ids: readonly string[], currencyOf: ReadonlyMap<string, string>): boolean {
  const currencies = new Set<string | undefined>(ids.map((id) => currencyOf.get(id)));
  return !currencies.has(undefined) && currencies.size <= 1;
}

export function checkTrendAccounts(ids: readonly string[], currencies: ReadonlyMap<string, string>): TrendAccountsCheck {
  if (ids.some((id) => !currencies.has(id))) return { reason: 'notFound' };
  return sameCurrency(ids, currencies) ? { ok: true } : { reason: 'viewOptionsInvalid' };
}

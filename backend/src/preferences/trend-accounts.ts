import { sameCurrency } from './view-options';

export type TrendAccountsCheck = { readonly ok: true } | { readonly reason: 'notFound' | 'viewOptionsInvalid' };

export function checkTrendAccounts(ids: readonly string[], currencies: ReadonlyMap<string, string>): TrendAccountsCheck {
  if (ids.some((id) => !currencies.has(id))) return { reason: 'notFound' };
  return sameCurrency(ids, currencies) ? { ok: true } : { reason: 'viewOptionsInvalid' };
}

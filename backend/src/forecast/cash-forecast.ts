import { daysBetween } from '../dates/calendar-month';
import { accountsKey, maxPathAgeDays, pathEnd, type StoredBalanceForecast } from './balance-path';
import type { CashForecast, ForecastInput } from './forecast-types';

type ByModel = Extract<CashForecast, { method: 'model' }>;
type ByRules = Extract<CashForecast, { method: 'rules' }>;

/** What makes the cash after today: the model, going on from the cash at the end of the anchor day, or the rules. */
export type CashSource = (ByModel & { readonly balanceMinor: bigint }) | ByRules;

/** A path holds for exactly the accounts it was made for, up to 7 days after its last balance day, while its days begin by tomorrow and reach past today. */
function isUsable({ accountsKey: madeFor, path }: StoredBalanceForecast, input: ForecastInput, anchor: string): boolean {
  if (madeFor !== accountsKey(input.cashAccounts.map(({ id }) => id))) return false;
  const age = daysBetween(path.through, anchor);
  return age >= 0 && age <= maxPathAgeDays && path.through <= input.today && pathEnd(path) > input.today;
}

/** The model where its stored path may be used, else the rules with the reason. */
export function cashSource(input: ForecastInput, anchor: string): CashSource {
  const { enabled, stored, balanceAtAnchor } = input.model;
  if (!enabled) return { method: 'rules', reason: 'off' };
  if (input.assumptions.spendingBasis !== 'automatic') return { method: 'rules', reason: 'basisChosen' };
  if (stored === null || balanceAtAnchor === null || !isUsable(stored, input, anchor)) return { method: 'rules', reason: 'none' };
  return { method: 'model', forecast: stored, balanceMinor: balanceAtAnchor };
}

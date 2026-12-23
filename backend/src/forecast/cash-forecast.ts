import { daysBetween } from '../dates/calendar-month';
import { accountsKey, maxPathAgeDays, pathEnd, type StoredBalanceForecast } from './balance-path';
import type { CashForecast, ForecastDay, ForecastInput, ScheduledEntry } from './forecast-types';
import { withModelledCash } from './modelled-cash';

export interface RulesCash {
  readonly anchor: string;
  /** The rules' projected days after today. */
  readonly days: readonly ForecastDay[];
  /** The planned events after the anchor day, by day. */
  readonly events: readonly ScheduledEntry[];
  readonly incomeChangeMinor: bigint;
}

export interface ForecastCash {
  readonly cash: CashForecast;
  readonly days: readonly ForecastDay[];
}

/** A path holds for exactly the accounts it was made for, up to 7 days after its last balance day, while its days begin by tomorrow and reach past today. */
function isUsable({ accountsKey: madeFor, path }: StoredBalanceForecast, input: ForecastInput, anchor: string): boolean {
  if (madeFor !== accountsKey(input.cashAccounts.map(({ id }) => id))) return false;
  const age = daysBetween(path.through, anchor);
  return age >= 0 && age <= maxPathAgeDays && path.through <= input.today && pathEnd(path) > input.today;
}

/** The projected days with the cash of the model where it may be used, else as the rules have them, with the reason. */
export function forecastCash(input: ForecastInput, { anchor, days, events, incomeChangeMinor }: RulesCash): ForecastCash {
  const { enabled, stored, balanceAtAnchor } = input.model;
  const byRules = (reason: Extract<CashForecast, { method: 'rules' }>['reason']) => ({ cash: { method: 'rules', reason }, days }) as const;
  if (!enabled) return byRules('off');
  if (input.assumptions.spendingBasis !== 'automatic') return byRules('basisChosen');
  if (stored === null || balanceAtAnchor === null || !isUsable(stored, input, anchor)) return byRules('none');
  const modelled = { path: stored.path, anchor, balanceMinor: balanceAtAnchor, events, incomeChangeMinor };
  return { cash: { method: 'model', forecast: stored }, days: withModelledCash(days, modelled) };
}

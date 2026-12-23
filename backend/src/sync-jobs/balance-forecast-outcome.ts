import { averageMiss, type Replay } from '../forecast/average-miss';
import { accountsKey, pathEnd, type StoredBalanceForecast } from '../forecast/balance-path';
import { balanceSeries, minSeriesDays, olderVersions } from '../forecast/balance-series';
import { historyMonths, requiredHistoryMonths } from '../forecast/history-months';
import { lastReadDay } from '../forecast/last-read-day';
import type { BalanceModel } from '../ml/balance-model';
import { cashAccount, cashAccountsOf } from '../read-api/cash-accounts';
import type { BalanceForecastSource } from '../storage/postgres-balance-forecasts';
import type { AccountFigures } from '../storage/postgres-net-worth-reads';

export interface BalanceForecastOutcome {
  readonly accountIds: readonly string[];
  readonly forecast: Omit<StoredBalanceForecast, 'madeAt'>;
}

/** The accounts of the dashboard's trend while they can be forecast, else the default ones; none when these cannot be either. */
export function forecastAccounts({
  accounts,
  trendAccounts,
}: Pick<BalanceForecastSource, 'accounts' | 'trendAccounts'>): readonly AccountFigures[] {
  const ofTrend = trendAccounts === null ? 'notFound' : cashAccountsOf(accounts, trendAccounts);
  const chosen = typeof ofTrend === 'string' ? cashAccountsOf(accounts, undefined) : ofTrend;
  return typeof chosen === 'string' ? [] : chosen;
}

/** Asks the model about the cash accounts' balances and, for the accuracy, about their older versions in the same call. */
export async function balanceForecastOutcome(
  source: BalanceForecastSource,
  model: BalanceModel,
  today: string,
  signal: AbortSignal,
): Promise<BalanceForecastOutcome | 'nothingToAsk' | 'unavailable'> {
  const accounts = forecastAccounts(source);
  const currency = accounts[0]?.currency;
  if (currency === undefined || historyMonths(accounts.map(cashAccount), today).length < requiredHistoryMonths) return 'nothingToAsk';
  const histories = accounts.map(({ history }) => history);
  const series = balanceSeries(histories, lastReadDay(accounts, today));
  // January and February are two complete months of 59 days.
  if (series === undefined || series.balances.length < minSeriesDays || pathEnd(series) <= today) return 'nothingToAsk';
  const versions = olderVersions(series);
  const asked = [series, ...versions].map(({ balances }) => balances);
  const answer = await model.ask(asked, signal);
  if (answer === 'unavailable') return answer;
  const [path, ...older] = answer.paths;
  if (path === undefined || older.length !== versions.length) return 'unavailable';
  const replays = versions.map((version, index): Replay => ({ version, middle: older[index]?.middle ?? [] }));
  const accountIds = accounts.map(({ id }) => id);
  return {
    accountIds,
    forecast: {
      accountsKey: accountsKey(accountIds),
      model: answer.model,
      historyFrom: series.from,
      path: { through: series.through, low: path.low, middle: path.middle, high: path.high },
      accuracy: averageMiss(series, replays, { events: source.events, currency }),
    },
  };
}

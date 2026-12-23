import type { CashAccount, CoveredAccount, ForecastInput } from '../forecast/forecast-types';
import { lastReadDay } from '../forecast/last-read-day';
import { cashSeries } from '../net-worth/cash-series';
import type { NetWorthOptions } from '../net-worth/figures';
import { netWorth } from '../net-worth/net-worth-total';
import type { ForecastSnapshot } from '../storage/postgres-forecast-reads';
import type { AccountFigures } from '../storage/postgres-net-worth-reads';
import { cashAccountsOf, type InputRefusal, isHistoryAccount } from './cash-accounts';
import { figureNow, netWorthItems } from './net-worth-items';

function covered({ id, currency, coveredFrom, through }: AccountFigures): CoveredAccount {
  return { id, currency, coveredFrom, through };
}

function cash(account: AccountFigures): CashAccount {
  return { ...covered(account), currentMinor: account.current?.amountMinor ?? null };
}

/** Today's net worth and investments bucket in the forecast currency, with its items left out for having no amount (R8). */
function netWorthStart(snapshot: ForecastSnapshot, currency: string | undefined, options: NetWorthOptions) {
  const items = netWorthItems(snapshot.accounts, snapshot.depots, snapshot.manual);
  const inCurrency = items.map(figureNow).filter((item) => item.currency === currency);
  const { totals, missing } = netWorth(inCurrency, options);
  const total = totals.find((candidate) => candidate.currency === currency);
  return {
    netWorthMinor: total?.totalMinor ?? 0n,
    investmentsMinor: options.investments ? (total?.split.investments ?? 0n) : 0n,
    missing,
  };
}

/** The cash accounts' summed balance at the end of the last day through which every one of them was read. */
function balanceAtAnchor(chosen: readonly AccountFigures[], today: string): bigint | null {
  const histories = chosen.map((account) => account.history);
  return cashSeries(histories, [lastReadDay(chosen, today)])[0] ?? null;
}

export interface InputRequest {
  readonly today: string;
  readonly months: number;
  readonly accounts: readonly string[] | undefined;
  readonly options: NetWorthOptions;
  /** Whether the instance forecasts the cash with the model. */
  readonly modelEnabled: boolean;
}

/** The rules' input from one snapshot, or the refusal of the chosen cash accounts. */
export function forecastInput(snapshot: ForecastSnapshot, request: InputRequest): ForecastInput | InputRefusal {
  const chosen = cashAccountsOf(snapshot.accounts, request.accounts);
  if (typeof chosen === 'string') return chosen;
  return {
    today: request.today,
    months: request.months,
    cashAccounts: chosen.map(cash),
    historyAccounts: snapshot.accounts.filter(isHistoryAccount).map(covered),
    sums: snapshot.sums,
    bookings: snapshot.bookings,
    events: snapshot.events,
    assumptions: snapshot.assumptions,
    model: {
      enabled: request.modelEnabled,
      stored: snapshot.balanceForecast,
      balanceAtAnchor: balanceAtAnchor(chosen, request.today),
    },
    choices: snapshot.choices,
    ...netWorthStart(snapshot, chosen[0]?.currency, request.options),
  };
}

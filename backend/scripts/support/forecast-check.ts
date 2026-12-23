import { accountDay } from '../../src/banking/fints/checks';
import { addDays, monthOf, monthRange } from '../../src/dates/calendar-month';
import { accountsKey } from '../../src/forecast/balance-path';
import { type BalanceSeries, balanceSeries } from '../../src/forecast/balance-series';
import { forecast } from '../../src/forecast/forecast-projection';
import { defaultAssumptions } from '../../src/forecast/forecast-settings-input';
import type { CashAccount, ForecastInput, ModelInput } from '../../src/forecast/forecast-types';
import { historyMonths } from '../../src/forecast/history-months';
import { detectionSince } from '../../src/forecast/recurring-payments';
import type { BalanceModel, BalancePaths } from '../../src/ml/balance-model';
import { balanceAt } from '../../src/net-worth/account-day-balance';
import { coveredAccount, isHistoryAccount } from '../../src/read-api/cash-accounts';
import type { AccountFigures } from '../../src/storage/postgres-net-worth-reads';
import { forecastAccounts } from '../../src/sync-jobs/balance-forecast-outcome';
import type { ForecastHistory } from './forecast-history';

export const methods = ['model', 'rules', 'unchanged'] as const;

export type Method = (typeof methods)[number];

/** The misses of each method over the compared days, summed, in millionths of a month's outflow. */
export interface Misses {
  readonly days: number;
  readonly sums: Readonly<Record<Method, bigint>>;
}

export interface ForecastCheck {
  readonly days: number;
  readonly lowest: Misses;
  /** The misses of the balance this many days ahead. */
  readonly ahead: ReadonlyMap<number, Misses>;
}

export const horizons = [30, 90, 180] as const;

const lowestWithin = 30;
const comparedDaysOfMonth = ['01', '11', '21'];
const mostDays = 36;
const fewestMonthsBefore = 3;
const millionths = 1_000_000n;
/** Enough listed months to reach 180 days ahead from any day of a month. */
const listedMonths = 7;

interface PastDay {
  /** The day that the forecast takes for today. Everything up to the day before is known. */
  readonly day: string;
  readonly series: BalanceSeries;
  readonly outflowMinor: bigint;
}

type Balances = (day: string) => bigint;

interface ComparedDay extends PastDay {
  readonly real: Balances;
  readonly forecasts: Readonly<Record<Method, Balances>>;
}

/** The cash accounts as they were on that day, each read up to the day before. */
function cashOn(cash: readonly AccountFigures[], day: string): readonly CashAccount[] {
  const through = addDays(day, -1);
  return cash.map((account) => ({ ...coveredAccount(account), through, currentMinor: balanceAt(account.history, through) }));
}

/** What a forecast on that day would have read. The model's path is left out. */
function inputOn(history: ForecastHistory, cash: readonly AccountFigures[], day: string): ForecastInput {
  const through = addDays(day, -1);
  const since = detectionSince(day);
  return {
    today: day,
    months: listedMonths,
    cashAccounts: cashOn(cash, day),
    historyAccounts: history.accounts.filter(isHistoryAccount).map((account) => {
      const covered = coveredAccount(account);
      return { ...covered, through: covered.through !== null && covered.through < through ? covered.through : through };
    }),
    sums: history.sums,
    bookings: history.bookings.filter(({ bookingDate }) => bookingDate >= since && bookingDate < day),
    events: history.events.filter(({ createdAt }) => accountDay(createdAt) < day),
    assumptions: defaultAssumptions,
    model: { enabled: false, stored: null, balanceAtAnchor: null },
    choices: new Map(),
    netWorthMinor: 0n,
    investmentsMinor: 0n,
    missing: [],
  };
}

/** The average outflow of the cash accounts over these months. */
function monthlyOutflow({ sums }: ForecastHistory, cash: readonly AccountFigures[], months: readonly string[]): bigint {
  const ids = new Set(cash.map(({ id }) => id));
  const counted = sums.filter(({ accountId, month, currency }) => {
    return ids.has(accountId) && months.includes(month) && currency === cash[0]?.currency;
  });
  return -counted.reduce((sum, { outMinor }) => sum + outMinor, 0n) / BigInt(months.length);
}

/** The newest days to compare: the 1st, 11th and 21st with 3 complete months before and 30 known days after, oldest first. */
function pastDays(history: ForecastHistory, cash: readonly AccountFigures[], lastDay: string): readonly PastDay[] {
  const histories = cash.map((account) => account.history);
  const first = cash.map(({ coveredFrom }) => coveredFrom ?? lastDay).sort()[0] ?? lastDay;
  const candidates = monthRange(monthOf(first), monthOf(lastDay)).flatMap((month) => comparedDaysOfMonth.map((day) => `${month}-${day}`));
  const days: PastDay[] = [];
  for (const day of candidates.reverse()) {
    if (days.length === mostDays) break;
    if (addDays(day, lowestWithin) > lastDay) continue;
    const months = historyMonths(cashOn(cash, day), day);
    const series = balanceSeries(histories, addDays(day, -1));
    if (months.length < fewestMonthsBefore || series === undefined) continue;
    const outflowMinor = monthlyOutflow(history, cash, months);
    if (outflowMinor > 0n) days.push({ day, series, outflowMinor });
  }
  return days.reverse();
}

function known(balance: bigint | null | undefined): bigint {
  if (balance === undefined || balance === null) throw new RangeError('a compared day without a balance');
  return balance;
}

/** The cash that the forecast shows on each later day. */
function projected(input: ForecastInput): Balances {
  const result = forecast(input);
  if (result.status !== 'ready') throw new RangeError('a compared day without enough history');
  const byDay = new Map(result.days.map(({ day, cashMinor }) => [day, cashMinor]));
  return (day) => known(byDay.get(day));
}

function modelInput({ series }: PastDay, cash: readonly AccountFigures[], model: string, path: BalancePaths['paths'][number]): ModelInput {
  const stored = {
    accountsKey: accountsKey(cash.map(({ id }) => id)),
    model,
    madeAt: new Date(0),
    historyFrom: series.from,
    path: { ...path, through: series.through },
    accuracy: null,
  };
  return { enabled: true, stored, balanceAtAnchor: known(series.balances.at(-1)) };
}

function lowestOf(balances: Balances, day: string): bigint {
  let lowest = balances(addDays(day, 1));
  for (let index = 2; index <= lowestWithin; index += 1) {
    const balance = balances(addDays(day, index));
    if (balance < lowest) lowest = balance;
  }
  return lowest;
}

/** Rounds the model's miss up and the others' down, so that the model never reads better than it is. */
function shareOf(method: Method, forecastMinor: bigint, realMinor: bigint, outflowMinor: bigint): bigint {
  const miss = forecastMinor < realMinor ? realMinor - forecastMinor : forecastMinor - realMinor;
  return (miss * millionths + (method === 'model' ? outflowMinor - 1n : 0n)) / outflowMinor;
}

function missesOf(compared: readonly ComparedDay[], figure: (balances: Balances, day: string) => bigint): Misses {
  const sums = { model: 0n, rules: 0n, unchanged: 0n };
  for (const { day, outflowMinor, real, forecasts } of compared)
    for (const method of methods) sums[method] += shareOf(method, figure(forecasts[method], day), figure(real, day), outflowMinor);
  return { days: compared.length, sums };
}

/**
 * Forecasts the past days of the cash accounts as the app would have on each of them, and compares the model, the rules with
 * their longest average and an unchanged balance with what came. The model is asked once, about all days.
 */
export async function forecastCheck(history: ForecastHistory, model: BalanceModel): Promise<ForecastCheck | 'tooFew' | 'unavailable'> {
  const cash = forecastAccounts(history);
  const [lastDay = ''] = cash.map(({ through }) => through ?? '').sort();
  const days = lastDay === '' ? [] : pastDays(history, cash, lastDay);
  if (days.length === 0) return 'tooFew';
  const answer = await model.ask(
    days.map(({ series }) => series.balances),
    new AbortController().signal,
  );
  if (answer === 'unavailable') return answer;
  const real: Balances = (day) => cash.reduce((sum, { history: balances }) => sum + known(balanceAt(balances, day)), 0n);
  const compared = answer.paths.flatMap((path, index): ComparedDay[] => {
    const past = days[index];
    if (past === undefined) return [];
    const input = inputOn(history, cash, past.day);
    const withModel = { ...input, model: modelInput(past, cash, answer.model, path) };
    const last = known(past.series.balances.at(-1));
    return [{ ...past, real, forecasts: { model: projected(withModel), rules: projected(input), unchanged: () => last } }];
  });
  const ahead = horizons.map((horizon): [number, Misses] => {
    const reached = compared.filter(({ day }) => addDays(day, horizon) <= lastDay);
    return [horizon, missesOf(reached, (balances, day) => balances(addDays(day, horizon)))];
  });
  return { days: compared.length, lowest: missesOf(compared, lowestOf), ahead: new Map(ahead) };
}

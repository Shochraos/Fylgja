import { separatorsOf } from './amount-input';
import type { ReadyForecast } from './forecast-reads';
import type { HistoryBar } from './net-worth-figures';
import { showReturn } from './return-input';

// The figures and phrases the forecast summary derives from a ready answer.
// Amounts stay minor-unit strings; the percent change is worked out in
// `bigint` and only displayed. Chart coordinates are whole minor units as
// numbers, exact below 2^53.

type SpendingBasis = ReadyForecast['basis'];

const basisPhrases: Readonly<Record<SpendingBasis, string>> = {
  lastMonth: 'last month',
  '3m': 'in the last 3 months',
  '12m': 'in the last 12 months',
};

/** How the summary names the spending basis: `"in the last 3 months"`. */
export function basisPhrase(basis: SpendingBasis): string {
  return basisPhrases[basis];
}

/** A length of `months`: `"1 month"`, `"14 months"`. */
export function monthsText(months: number): string {
  return months === 1 ? '1 month' : `${months} months`;
}

/** The summary title for a horizon of `months`: `"Net worth in 12 months"`, `"Net worth in 1 month"`. */
export function horizonTitle(months: number): string {
  return `Net worth in ${monthsText(months)}`;
}

/**
 * The change as a percentage of the start, rounded half away from zero to one decimal, as a decimal string for
 * `Intl.NumberFormat` (`"2.3"`, `"-0.4"`, `"0.0"`); `null` when the start is 0 or below, where a share means nothing.
 */
export function changePercent(changeMinor: string, startMinor: string): string | null {
  const start = BigInt(startMinor);
  if (start <= 0n) return null;
  const scaled = BigInt(changeMinor) * 1000n;
  const magnitude = scaled < 0n ? -scaled : scaled;
  const tenths = (magnitude * 2n + start) / (2n * start);
  const sign = scaled < 0n && tenths > 0n ? '-' : '';
  return `${sign}${tenths / 10n}.${tenths % 10n}`;
}

/** One point of the net worth chart, placed by its day; amounts in minor units. */
export interface ChartPoint {
  readonly day: string;
  /** The day's midnight UTC in milliseconds: the x position. */
  readonly time: number;
  /** The net worth the history recorded: past points and today. */
  readonly actual?: number;
  /** The forecast net worth: today and each listed month's end. */
  readonly forecast?: number;
  /** The likely range, low to high; zero width at today. */
  readonly range?: [number, number];
  /** The month of this month-end point has planned events. */
  readonly event?: boolean;
}

const timeOf = (day: string) => Date.parse(`${day}T00:00:00Z`);

function monthEnd(month: string): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

/**
 * The chart's points: the history's complete points before today (`history` in the forecast's currency, partial
 * points left out), today's net worth where the actual and the forecast lines meet, then each listed month's end.
 */
export function forecastChartPoints(history: readonly HistoryBar[], forecast: ReadyForecast): ChartPoint[] {
  const { today } = forecast;
  const start = Number(forecast.start.netWorthMinor);
  const past = history
    .filter(({ day, partial }) => !partial && day < today)
    .map(({ day, amountMinor }): ChartPoint => ({ day, time: timeOf(day), actual: Number(amountMinor) }));
  const todayPoint: ChartPoint = { day: today, time: timeOf(today), actual: start, forecast: start, range: [start, start] };
  const ahead = forecast.months.flatMap((month): ChartPoint[] => {
    const day = monthEnd(month.month);
    if (day <= today) return [];
    return [
      {
        day,
        time: timeOf(day),
        forecast: Number(month.netWorthMinor),
        range: [Number(month.lowMinor), Number(month.highMinor)],
        event: month.plannedEvents > 0,
      },
    ];
  });
  return [...past, todayPoint, ...ahead];
}

/**
 * The summary's description: the basis the figures use, the income when one is set and the return when it is not 0,
 * as in "Estimate if you keep spending like in the last 3 months, with €3,000.00 income a month and a 5 % return a year".
 * A saved income is left out while the model makes the cash, because it does not count then.
 * `format` shows an amount in the forecast's currency (masked while amounts are hidden).
 */
export function summaryDescription(forecast: ReadyForecast, format: (minor: string) => string, locale: string): string {
  const { investmentReturn } = forecast.assumptions;
  const incomeMinor = forecast.cash.method === 'model' ? null : forecast.assumptions.monthlyIncomeMinor;
  let text = `Estimate if you keep spending like ${basisPhrase(forecast.basis)}`;
  if (incomeMinor !== null) text += `, with ${format(incomeMinor)} income a month`;
  if (investmentReturn !== '0') {
    // The input keeps an ASCII minus (`showReturn`); text reads with a true one.
    const rate = showReturn(investmentReturn, separatorsOf(locale, forecast.currency).decimal).replace('-', '\u2212');
    text += `${incomeMinor === null ? ' with' : ' and'} a ${rate} % return a year`;
  }
  return text;
}

import { accountDay } from '../banking/fints/checks';
import { daysOfMonth, isCalendarMonth, monthOf, monthRange, previousMonth } from '../dates/calendar-month';
import { forecast } from '../forecast/forecast-projection';
import type { ForecastDay, ForecastResult, ScheduledEntry } from '../forecast/forecast-types';
import type { NetWorthOptions } from '../net-worth/figures';
import type { PostgresForecastReads } from '../storage/postgres-forecast-reads';
import { forecastInput, type InputRefusal } from './forecast-input';

type Snapshots = Pick<PostgresForecastReads, 'snapshot'>;

export const forecastMonths = { min: 1, max: 36, fallback: 12 } as const;

export const upcomingLimit = { min: 1, max: 20, fallback: 5 } as const;

/** Booked history is read from the first day of the month this many months before today's. */
const historyMonthsBack = 13;

const everythingCounted: NetWorthOptions = { investments: true, liabilities: true };

export type NotEnoughHistory = Extract<ForecastResult, { status: 'notEnoughHistory' }>;

type Accounts = readonly string[] | undefined;

export interface ForecastQuery extends NetWorthOptions {
  readonly months: number;
  readonly accounts?: Accounts;
}

export interface DaysQuery {
  readonly month?: string | undefined;
  readonly accounts?: Accounts;
}

export interface UpcomingQuery {
  readonly limit: number;
  readonly accounts?: Accounts;
}

export interface CashDay {
  readonly day: string;
  readonly cashMinor: bigint | null;
  readonly entries: readonly ScheduledEntry[];
}

export type DaysForecast =
  | NotEnoughHistory
  | {
      readonly status: 'ready';
      readonly currency: string;
      readonly month: string;
      readonly days: readonly CashDay[];
      readonly lowest: { readonly day: string; readonly amountMinor: bigint } | null;
    };

export type UpcomingForecast =
  | NotEnoughHistory
  | {
      readonly status: 'ready';
      readonly currency: string;
      readonly entries: readonly ScheduledEntry[];
      readonly nextIncome: ScheduledEntry | null;
    };

function historySince(today: string): string {
  let month = monthOf(today);
  for (let index = 0; index < historyMonthsBack; index += 1) month = previousMonth(month);
  return `${month}-01`;
}

/** How many months after today's the month lies, when it is today's month up to the longest horizon later. */
function monthsAhead(today: string, month: string): number | undefined {
  if (!isCalendarMonth(month)) return undefined;
  const ahead = monthRange(monthOf(today), month).length - 1;
  return ahead >= 0 && ahead <= forecastMonths.max ? ahead : undefined;
}

/** Every day of the month with the projected cash after today, and the month's earliest lowest day. */
function cashDays(days: readonly ForecastDay[], currency: string, month: string): DaysForecast {
  const inMonth = days.filter((day) => monthOf(day.day) === month);
  const byDay = new Map(inMonth.map((day) => [day.day, day]));
  let lowest: ForecastDay | undefined;
  for (const day of inMonth) if (!lowest || day.cashMinor < lowest.cashMinor) lowest = day;
  return {
    status: 'ready',
    currency,
    month,
    days: daysOfMonth(month).map((day) => ({ day, cashMinor: byDay.get(day)?.cashMinor ?? null, entries: byDay.get(day)?.entries ?? [] })),
    lowest: lowest ? { day: lowest.day, amountMinor: lowest.cashMinor } : null,
  };
}

/** Composes one snapshot and the forecast rules for each forecast route. */
export class ForecastReads {
  readonly #snapshots: Snapshots;
  readonly #clock: () => Date;

  constructor(snapshots: Snapshots, clock: () => Date) {
    this.#snapshots = snapshots;
    this.#clock = clock;
  }

  forecast(userId: string, { months, accounts, ...options }: ForecastQuery): Promise<ForecastResult | InputRefusal> {
    return this.#run(userId, accountDay(this.#clock()), months, accounts, options);
  }

  async days(userId: string, query: DaysQuery): Promise<DaysForecast | InputRefusal> {
    const today = accountDay(this.#clock());
    const month = query.month ?? monthOf(today);
    const ahead = monthsAhead(today, month);
    if (ahead === undefined) return 'invalidRequest';
    const result = await this.#run(userId, today, ahead, query.accounts, everythingCounted);
    if (typeof result === 'string' || result.status === 'notEnoughHistory') return result;
    return cashDays(result.days, result.currency, month);
  }

  async upcoming(userId: string, query: UpcomingQuery): Promise<UpcomingForecast | InputRefusal> {
    const result = await this.#run(userId, accountDay(this.#clock()), forecastMonths.max, query.accounts, everythingCounted);
    if (typeof result === 'string' || result.status === 'notEnoughHistory') return result;
    const entries = result.days.flatMap((day) => day.entries);
    return {
      status: 'ready',
      currency: result.currency,
      entries: entries.slice(0, query.limit),
      nextIncome: entries.find((entry) => entry.kind === 'income') ?? null,
    };
  }

  async #run(
    userId: string,
    today: string,
    months: number,
    accounts: Accounts,
    options: NetWorthOptions,
  ): Promise<ForecastResult | InputRefusal> {
    const snapshot = await this.#snapshots.snapshot(userId, historySince(today));
    const input = forecastInput(snapshot, { today, months, accounts, options });
    return typeof input === 'string' ? input : forecast(input);
  }
}

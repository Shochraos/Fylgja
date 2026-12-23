import { accountDay } from '../banking/fints/checks';
import { isCalendarMonth, monthOf, monthRange } from '../dates/calendar-month';
import { bookedEntries } from '../forecast/booked-entries';
import { forecast } from '../forecast/forecast-projection';
import {
  type CashForecast,
  type ForecastInput,
  type ForecastResult,
  forecastMonths,
  type ScheduledEntry,
} from '../forecast/forecast-types';
import { type MonthDays, monthDays } from '../forecast/month-days';
import { detectionSince } from '../forecast/recurring-payments';
import type { NetWorthOptions } from '../net-worth/figures';
import type { ForecastSnapshot, PostgresForecastReads } from '../storage/postgres-forecast-reads';
import type { InputRefusal } from './cash-accounts';
import { forecastInput, type InputRequest } from './forecast-input';

type Snapshots = Pick<PostgresForecastReads, 'snapshot'>;

export const upcomingLimit = { min: 1, max: 20, fallback: 5 } as const;

const everythingCounted: NetWorthOptions = { investments: true, liabilities: true };

export type NotEnoughHistory = Extract<ForecastResult, { status: 'notEnoughHistory' }>;

type ReadyForecast = Extract<ForecastResult, { status: 'ready' }>;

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

export type DaysForecast =
  | NotEnoughHistory
  | (MonthDays & {
      readonly status: 'ready';
      readonly currency: string;
      readonly month: string;
      readonly cash: CashForecast;
    });

export type UpcomingForecast =
  | NotEnoughHistory
  | {
      readonly status: 'ready';
      readonly currency: string;
      readonly entries: readonly ScheduledEntry[];
      readonly nextIncome: ScheduledEntry | null;
    };

/** How many months the forecast must list after today's to reach the month, 0 for an earlier one; none beyond the longest horizon. */
function monthsAhead(today: string, month: string): number | undefined {
  if (!isCalendarMonth(month)) return undefined;
  const ahead = Math.max(0, monthRange(monthOf(today), month).length - 1);
  return ahead <= forecastMonths.max ? ahead : undefined;
}

/** The rules' input without the bookings a snapshot for an earlier month holds from before the forecast's own first day. */
function inputFrom(snapshot: ForecastSnapshot, request: InputRequest): ForecastInput | InputRefusal {
  const since = detectionSince(request.today);
  return forecastInput({ ...snapshot, bookings: snapshot.bookings.filter((booking) => booking.bookingDate >= since) }, request);
}

/** The month's booked and projected days on the cash accounts of a forecast that reaches the month. */
function daysFrom(snapshot: ForecastSnapshot, input: ForecastInput, result: ReadyForecast, month: string): MonthDays {
  const { today, currency } = result;
  const cashIds = new Set(input.cashAccounts.map((account) => account.id));
  const bookings = snapshot.bookings.filter((booking) => booking.currency === currency && cashIds.has(booking.accountId));
  return monthDays({
    month,
    today,
    todayMinor: result.start.cashMinor,
    histories: snapshot.accounts.filter((account) => cashIds.has(account.id)).map((account) => account.history),
    projected: result.days,
    booked: bookedEntries({ month, today, currency, bookings, events: snapshot.events, choices: snapshot.choices }),
  });
}

/** Composes one snapshot and the forecast rules for each forecast route. */
export class ForecastReads {
  readonly #snapshots: Snapshots;
  readonly #clock: () => Date;
  readonly #modelEnabled: () => boolean;

  constructor(snapshots: Snapshots, clock: () => Date, modelEnabled: () => boolean) {
    this.#snapshots = snapshots;
    this.#clock = clock;
    this.#modelEnabled = modelEnabled;
  }

  forecast(userId: string, { months, accounts, ...options }: ForecastQuery): Promise<ForecastResult | InputRefusal> {
    return this.#run(userId, accountDay(this.#clock()), months, accounts, options);
  }

  async days(userId: string, query: DaysQuery): Promise<DaysForecast | InputRefusal> {
    const today = accountDay(this.#clock());
    const month = query.month ?? monthOf(today);
    const months = monthsAhead(today, month);
    if (months === undefined) return 'invalidRequest';
    const snapshot = await this.#snapshots.snapshot(userId, detectionSince(month < monthOf(today) ? `${month}-01` : today));
    const request = { today, months, accounts: query.accounts, options: everythingCounted, modelEnabled: this.#modelEnabled() };
    const input = inputFrom(snapshot, request);
    if (typeof input === 'string') return input;
    const result = forecast(input);
    if (result.status === 'notEnoughHistory') return result;
    if (month < result.firstMonth) return 'invalidRequest';
    return { status: 'ready', currency: result.currency, month, cash: result.cash, ...daysFrom(snapshot, input, result, month) };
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
    const snapshot = await this.#snapshots.snapshot(userId, detectionSince(today));
    const input = forecastInput(snapshot, { today, months, accounts, options, modelEnabled: this.#modelEnabled() });
    return typeof input === 'string' ? input : forecast(input);
  }
}

import { primaryActionOf } from './bank-login-action';
import { todayInBerlin } from './berlin-day';
import type { CashBalance, ForecastDays, ForecastUpcoming, Overview } from './dashboard-reads';
import type { BankLogin } from './sync-state';

// The rules of the dashboard's month trend: which state a month's cash balance
// is in, the headline balance and the figures that compare it, which months
// the pager reaches, which bank logins a Sync now from the card starts, and
// which accounts the projection reads and what it draws.
// Amounts stay minor-unit strings; differences are taken with `bigint`.

export type TrendState = 'loading' | 'notSynced' | 'syncedThrough' | 'unchanged' | 'normal' | 'noAccounts';

export interface MonthTrend {
  readonly state: TrendState;
  /** The balance the card leads with; `asOf` is its day when that is not today (current month) or not the month end (past month). */
  readonly headline: { readonly amountMinor: string; readonly asOf: string | null } | null;
  /** Current month: the headline minus the previous month's last day. */
  readonly sinceFirst: string | null;
  /** Current month: the headline minus the previous month's day with the headline day's number. */
  readonly versus: { readonly amountMinor: string; readonly day: string } | null;
  /** Past month: its last day minus the previous month's last day. */
  readonly overMonth: string | null;
  /** Current month: the last known day when it lies before yesterday. */
  readonly syncedThrough: string | null;
  readonly lastKnownDay: string | null;
}

type CashDay = CashBalance['days'][number];
type KnownDay = CashDay & { readonly amountMinor: string };

/** How far back the month pager reaches: the current month and the 35 before it. */
const trendMonths = 36;

const isKnown = (day: CashDay): day is KnownDay => day.amountMinor !== null;

function difference(left: string | null, right: string | null): string | null {
  return left === null || right === null ? null : String(BigInt(left) - BigInt(right));
}

function utcDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

function dayBefore(day: string): string {
  const date = utcDay(day);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** `"2026-12"`, -1 → `"2026-11"`. */
export function shiftMonth(month: string, by: number): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, number - 1 + by, 1));
  return first.toISOString().slice(0, 7);
}

/** The oldest month the pager and the picker offer when `current` is this month. */
export function oldestTrendMonth(current: string): string {
  return shiftMonth(current, 1 - trendMonths);
}

/** Saturday or Sunday. */
export function isWeekend(day: string): boolean {
  const weekday = utcDay(day).getUTCDay();
  return weekday === 0 || weekday === 6;
}

/**
 * Every day from the 1st through `lastDay` is known and holds one balance,
 * which the previous month's last day, when known, also held: the figures show
 * no change at all.
 */
function isUnchanged(days: readonly CashDay[], lastDay: string, previousEnd: string | null): boolean {
  const covered = days.filter(({ day }) => day <= lastDay);
  const [first] = covered;
  if (first === undefined || !covered.every(isKnown)) return false;
  const balance = first.amountMinor;
  return covered.every(({ amountMinor }) => amountMinor === balance) && (previousEnd === null || previousEnd === balance);
}

const noFigures = { headline: null, sinceFirst: null, versus: null, overMonth: null, syncedThrough: null, lastKnownDay: null };

/** A past month: its month-end balance and the change over the month. */
function pastMonth(cash: CashBalance, last: KnownDay, previousEnd: string | null): MonthTrend {
  const lastDay = cash.days.at(-1);
  const monthEnd = lastDay?.amountMinor ?? null;
  return {
    ...noFigures,
    state: lastDay !== undefined && isUnchanged(cash.days, lastDay.day, previousEnd) ? 'unchanged' : 'normal',
    headline: monthEnd === null ? { amountMinor: last.amountMinor, asOf: last.day } : { amountMinor: monthEnd, asOf: null },
    overMonth: difference(monthEnd, previousEnd),
    lastKnownDay: last.day,
  };
}

/** The current month: today's balance, else the last known day, and the two figures that compare it. */
function currentMonth(cash: CashBalance, last: KnownDay, previousEnd: string | null, today: string): MonthTrend {
  const { current } = cash;
  const observed = current === null ? null : todayInBerlin(new Date(current.observedAt));
  const headline =
    current === null
      ? { amountMinor: last.amountMinor, asOf: last.day }
      : { amountMinor: current.amountMinor, asOf: observed !== null && observed < today ? observed : null };
  const headlineDay = headline.asOf ?? today;
  // The same day of the previous month, clamped to that month's length.
  const sameDay = cash.previousDays[Math.min(Number(headlineDay.slice(8)), cash.previousDays.length) - 1];
  const versusAmount = sameDay === undefined ? null : difference(headline.amountMinor, sameDay.amountMinor);
  const syncedThrough = last.day < dayBefore(today) ? last.day : null;
  // The days through today draw the headline, so a month is unchanged only when the headline also equals the last read day.
  const unchanged = isUnchanged(cash.days, last.day, previousEnd) && headline.amountMinor === last.amountMinor;
  const state = syncedThrough !== null ? 'syncedThrough' : unchanged ? 'unchanged' : 'normal';
  return {
    ...noFigures,
    state,
    headline,
    sinceFirst: difference(headline.amountMinor, previousEnd),
    versus: sameDay === undefined || versusAmount === null ? null : { amountMinor: versusAmount, day: sameDay.day },
    syncedThrough,
    lastKnownDay: last.day,
  };
}

/**
 * The last day a sync has read, as far as it carries the month of `cash`; `undefined` for a month without one. Reads
 * end yesterday, so at the start of the current month no day of it is read yet: when the month before was read to its
 * end, the balance follows on from that day. An older read leaves the month not synced.
 */
function lastReadDay(cash: CashBalance, today: string): KnownDay | undefined {
  const inMonth = cash.days.filter(isKnown).at(-1);
  if (inMonth !== undefined || cash.current === null || cash.month !== today.slice(0, 7)) return inMonth;
  const previousLast = cash.previousDays.at(-1);
  return previousLast !== undefined && isKnown(previousLast) ? previousLast : undefined;
}

/**
 * The days the chart draws: `cash.days`, and in the current month every day after the last read day through today at
 * the balance of `current`, which the headline shows too. Days before the first read stay unknown, and so do the days
 * of a past month that no sync has read.
 */
export function chartDays(cash: CashBalance, today: string): CashBalance['days'] {
  const { current } = cash;
  const last = lastReadDay(cash, today);
  if (current === null || last === undefined || cash.month !== today.slice(0, 7)) return cash.days;
  return cash.days.map((entry) => (entry.day > last.day && entry.day <= today ? { ...entry, amountMinor: current.amountMinor } : entry));
}

/** The trend of the month `cash` answers, seen on `today` (Europe/Berlin, `YYYY-MM-DD`). */
export function monthTrend(cash: CashBalance, today: string): MonthTrend {
  if (cash.currency === null) return { ...noFigures, state: 'noAccounts' };
  const isCurrent = cash.month === today.slice(0, 7);
  const previousEnd = cash.previousDays.at(-1)?.amountMinor ?? null;
  const last = lastReadDay(cash, today);
  if (last === undefined) return { ...noFigures, state: 'notSynced' };
  return isCurrent ? currentMonth(cash, last, previousEnd, today) : pastMonth(cash, last, previousEnd);
}

/**
 * The bank logins the user holds behind the trend's accounts whose next action
 * is Sync now; `accountIds` `null` means the owned checking accounts, as in
 * `GET /api/cash-balance`.
 */
export function trendLogins(overview: Overview, logins: readonly BankLogin[], accountIds: readonly string[] | null): readonly string[] {
  const chosen = accountIds === null ? null : new Set(accountIds);
  const inTrend = (item: Overview['banks'][number]['items'][number]) =>
    item.kind === 'account' && (chosen === null ? item.role === 'owner' && item.accountKind === 'checking' : chosen.has(item.id));
  const behindTrend = new Set(overview.banks.filter((group) => group.id !== null && group.items.some(inTrend)).map(({ id }) => id));
  return logins.filter((login) => behindTrend.has(login.id) && primaryActionOf(login) === 'syncNow').map(({ id }) => id);
}

type OverviewItem = Overview['banks'][number]['items'][number];
type OverviewAccount = Extract<OverviewItem, { kind: 'account' }>;
type ReadyDays = Extract<ForecastDays, { status: 'ready' }>;
export type ForecastEntry = Extract<ForecastUpcoming, { status: 'ready' }>['entries'][number];

/**
 * The accounts a forecast for the trend reads: the trend's accounts when every one is a bank account the user owns
 * that a login still syncs and all share one currency, else `null`, because the forecast refuses viewed and detached
 * accounts and accounts in two currencies. `trendAccounts` `null` means the owned checking accounts, as in
 * `GET /api/cash-balance`.
 */
export function forecastAccounts(overview: Overview, trendAccounts: readonly string[] | null): readonly string[] | null {
  const owned = overview.banks.flatMap((group) => group.items).filter((item): item is OverviewAccount => item.kind === 'account');
  const inTrend =
    trendAccounts === null
      ? owned.filter((account) => account.role === 'owner' && account.accountKind === 'checking')
      : trendAccounts.map((id) => owned.find((account) => account.id === id));
  const ids: string[] = [];
  for (const account of inTrend) {
    if (account === undefined || account.role !== 'owner' || !account.synced) return null;
    ids.push(account.id);
  }
  const currencies = new Set(inTrend.map((account) => account?.currency));
  return ids.length === 0 || currencies.size > 1 ? null : ids;
}

/** The trend's projection: too little history yet, or the projected days with their low and the next income. */
export type TrendProjection =
  | { readonly state: 'notEnoughHistory' }
  | {
      readonly state: 'ready';
      readonly days: ReadyDays['days'];
      readonly lowest: ReadyDays['lowest'];
      readonly nextIncome: ForecastEntry | null;
    };

/**
 * The projection of a balance in `currency` from the forecast's answers; `null` until the days are read and when none
 * are asked for. The next income waits for its own answer. After another choice of accounts the balance and the two
 * answers arrive one by one, so an answer in another currency than the balance is left out.
 */
export function trendProjection(
  days: ForecastDays | null | undefined,
  upcoming: ForecastUpcoming | null | undefined,
  currency: string | null,
): TrendProjection | null {
  if (days === undefined || days === null) return null;
  if (days.status === 'notEnoughHistory') return { state: 'notEnoughHistory' };
  if (days.currency !== currency) return null;
  const nextIncome = upcoming?.status === 'ready' && upcoming.currency === currency ? upcoming.nextIncome : null;
  return { state: 'ready', days: days.days, lowest: days.lowest, nextIncome };
}

/** What the chart draws of a projection: one value per day of the month, its low and the next income in the month. */
export interface ChartProjection {
  /** Aligned with the month's days: today's balance, from which the projection continues, then each later day's cash. */
  readonly series: readonly (string | null)[];
  readonly low: { readonly day: string; readonly amountMinor: string } | null;
  readonly income: ForecastEntry | null;
}

/** The chart's part of a ready projection over `cash`'s month, seen on `today`. */
export function chartProjection(
  cash: CashBalance,
  projection: Extract<TrendProjection, { state: 'ready' }>,
  today: string,
): ChartProjection {
  const projected = new Map(projection.days.map(({ day, cashMinor }) => [day, cashMinor]));
  const series = cash.days.map(({ day, amountMinor }) => (day === today ? amountMinor : day > today ? (projected.get(day) ?? null) : null));
  const { nextIncome } = projection;
  const income = nextIncome !== null && nextIncome.day.slice(0, 7) === cash.month ? nextIncome : null;
  return { series, low: projection.lowest, income };
}

/** Whole days from `today` to `day`, both `YYYY-MM-DD`. */
export function daysUntil(today: string, day: string): number {
  return Math.round((utcDay(day).getTime() - utcDay(today).getTime()) / 86_400_000);
}

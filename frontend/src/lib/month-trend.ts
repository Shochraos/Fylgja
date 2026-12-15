import { primaryActionOf } from './bank-login-action';
import { todayInBerlin } from './berlin-day';
import type { CashBalance, Overview } from './dashboard-reads';
import type { BankLogin } from './sync-state';

// The rules of the dashboard's month trend: which state a month's cash balance
// is in, the headline balance and the figures that compare it, which months
// the pager reaches and which bank logins a Sync now from the card starts.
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
  const state = syncedThrough !== null ? 'syncedThrough' : isUnchanged(cash.days, last.day, previousEnd) ? 'unchanged' : 'normal';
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

/** The trend of the month `cash` answers, seen on `today` (Europe/Berlin, `YYYY-MM-DD`). */
export function monthTrend(cash: CashBalance, today: string): MonthTrend {
  if (cash.currency === null) return { ...noFigures, state: 'noAccounts' };
  const last = cash.days.filter(isKnown).at(-1);
  if (last === undefined) return { ...noFigures, state: 'notSynced' };
  const previousEnd = cash.previousDays.at(-1)?.amountMinor ?? null;
  return cash.month === today.slice(0, 7) ? currentMonth(cash, last, previousEnd, today) : pastMonth(cash, last, previousEnd);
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

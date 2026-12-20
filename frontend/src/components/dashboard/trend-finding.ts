import type { CashBalance } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import type { MonthTrend } from '@/lib/month-trend';
import { useAmountsHidden, useShownAmount } from '@/lib/shown-amount';
import { monthLabel } from './MonthPager';

// The text alternative of a balance chart: what the month's balance is and how
// it moved, in words. The cash balance card and the Account card name their
// own subject; amounts stay out of it while they are hidden.

export type Direction = 'up' | 'down' | 'unchanged';

export function directionOf(minor: string): Direction {
  const change = BigInt(minor);
  return change > 0n ? 'up' : change < 0n ? 'down' : 'unchanged';
}

export function absolute(minor: string): string {
  return minor.startsWith('-') ? minor.slice(1) : minor;
}

interface Finding {
  /** What the chart shows the balance of: "Cash balance", or an account's name. */
  readonly subject: string;
  readonly month: string;
  /** The headline balance as shown; `null` while amounts are hidden. */
  readonly amount: string | null;
  readonly day: string;
  readonly change: { readonly direction: Direction; readonly amount: string | null } | null;
  readonly since: string;
}

/**
 * "Cash balance in December 2026: €1,284.50 on 15 Dec, down €412.10 since 1 Dec." With amounts hidden it keeps the
 * direction only: "Cash balance in December 2026 on 15 Dec, down since 1 Dec."
 */
function trendFinding({ subject, month, amount, day, change, since }: Finding): string {
  const balance = amount === null ? `${subject} in ${month} on ${day}` : `${subject} in ${month}: ${amount} on ${day}`;
  if (change === null) return `${balance}.`;
  if (change.direction === 'unchanged') return `${balance}, unchanged since ${since}.`;
  const moved = change.amount === null ? change.direction : `${change.direction} ${change.amount}`;
  return `${balance}, ${moved} since ${since}.`;
}

/**
 * The finding of `trend`, the trend of `cash` seen on `today`, for a chart of `subject`'s balance; `null` while the
 * month has no balance to show.
 */
export function useTrendFinding(subject: string, cash: CashBalance, trend: MonthTrend, today: string): string | null {
  const locale = useLocale();
  const shown = useShownAmount();
  const hidden = useAmountsHidden();
  const { currency } = cash;
  if (currency === null || trend.headline === null) return null;
  const day = (iso: string) => formatDay(iso, locale, today);
  const isCurrent = cash.month === today.slice(0, 7);
  const first = `${cash.month}-01`;
  const monthEnd = cash.days.at(-1)?.day ?? first;
  const { amountMinor, asOf } = trend.headline;
  const change = isCurrent ? trend.sinceFirst : trend.overMonth;
  return trendFinding({
    subject,
    month: monthLabel(cash.month, locale),
    amount: hidden ? null : shown(amountMinor, currency),
    day: day(asOf ?? (isCurrent ? today : monthEnd)),
    change: change === null ? null : { direction: directionOf(change), amount: hidden ? null : shown(absolute(change), currency) },
    since: day(first),
  });
}

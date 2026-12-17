import type { Coverage } from './spending-coverage';
import type { PeriodChoice } from './spending-periods';

// How the Categories page names its periods, days and shares: "1–18 November",
// "20 August", "57.8%". A day carries its year only when it is not in today's year.

function utc(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

/** Day and month in full, with the year when asked. */
function dayFormat(locale: string, withYear: boolean): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
}

function longDay(day: string, locale: string, withYear: boolean): string {
  return dayFormat(locale, withYear).format(utc(day));
}

/** `"2026-08-20"` → `"20 August"`; `"2025-08-20"` → `"20 August 2025"` in 2026. */
export function dayText(day: string, locale: string, today: string): string {
  return longDay(day, locale, day.slice(0, 4) !== today.slice(0, 4));
}

/**
 * A range as the locale writes it: `"2026-11-01"`, `"2026-11-18"` → `"1–18 November"` in `en-DE`,
 * `"November 1 – 18"` in `en-US`; across months `"5 October – 4 November"`; a single day once.
 */
export function rangeText(from: string, to: string, locale: string, today: string): string {
  const year = today.slice(0, 4);
  const withYear = from.slice(0, 4) !== year || to.slice(0, 4) !== year;
  return dayFormat(locale, withYear).formatRange(utc(from), utc(to));
}

/** `"2026-11"` → `"November 2026"`. */
export function monthText(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(utc(`${month}-01`));
}

/** `"2026-11"` → `"Nov"`. */
export function shortMonthText(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(utc(`${month}-01`));
}

/** What the period select's button shows for `choice`: `"Nov 2026"`, `"Last 3 months"`, `"5–18 November"`. */
export function periodText(choice: PeriodChoice, locale: string, today: string): string {
  switch (choice.kind) {
    case 'month':
      return new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(utc(`${choice.month}-01`));
    case 'last3':
      return 'Last 3 months';
    case 'year':
      return 'This year';
    case 'custom':
      return rangeText(choice.from, choice.to, locale, today);
  }
}

/** A share in basis points with one decimal: `5776` → `"57.8%"`. */
export function shareText(basisPoints: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
    basisPoints / 10_000,
  );
}

/** What a coverage warning speaks of: the charts' totals or the table's rows. */
export type CoverageSubject = 'totals' | 'rows';

const coverageConsequence: Record<CoverageSubject, string> = {
  totals: 'Totals cover only those days.',
  rows: 'Only bookings from those days are listed.',
};

/**
 * The warning under a partly synced period's figures: "Synced from 20 August to 17 November. Totals
 * cover only those days." (the table: "Only bookings from those days are listed."), or "Not synced
 * yet." while an account never read; `null` when covered.
 */
export function coverageText(state: Coverage, locale: string, today: string, subject: CoverageSubject = 'totals'): string | null {
  if (state.state !== 'partial') return null;
  if (state.from === null || state.to === null) return 'Not synced yet.';
  return `Synced from ${dayText(state.from, locale, today)} to ${dayText(state.to, locale, today)}. ${coverageConsequence[subject]}`;
}

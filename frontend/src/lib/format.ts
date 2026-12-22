// How amounts and dates read on screen: the user's locale, the account
// currency, a true minus sign, and dates without the year when it is this year.
// Amounts arrive as minor-unit strings and never pass through a float.

import { fractionDigitsOf } from './currency-digits';

const minusSign = '\u2212';

const minorUnits = /^(-?)(\d+)$/;

/** The formatted pieces of an amount, the true minus sign included. */
function amountPieces(minor: string, currency: string, locale: string): Intl.NumberFormatPart[] {
  const match = minorUnits.exec(minor);
  if (match === null) throw new RangeError('An amount must be a whole number of minor units.');
  const [, sign = '', digits = '0'] = match;
  const fractionDigits = fractionDigitsOf(currency, locale);
  const padded = digits.padStart(fractionDigits + 1, '0');
  const whole = BigInt(padded.slice(0, padded.length - fractionDigits));
  const fraction = padded.slice(padded.length - fractionDigits);
  const negative = sign === '-' && /[1-9]/.test(digits);

  // `signDisplay: 'always'` puts a plus sign where this locale writes a sign,
  // also for a whole part of 0, so a negative amount below one unit keeps it.
  const parts = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    signDisplay: negative ? 'always' : 'auto',
  }).formatToParts(whole);

  return parts.map((part) => {
    if (part.type === 'fraction') return { ...part, value: fraction };
    if (part.type === 'plusSign' || part.type === 'minusSign') return { ...part, value: minusSign };
    return part;
  });
}

/** `"-123456"`, `"EUR"`, `"en"` → `"−€1,234.56"`. */
export function formatAmount(minor: string, currency: string, locale: string): string {
  return amountPieces(minor, currency, locale)
    .map(({ value }) => value)
    .join('');
}

/** An amount split around its decimals: `"−€1,234"`, `".56"`, `""`; `de` gives `"1.234"`, `",56"`, `" €"`. */
export interface AmountParts {
  readonly lead: string;
  /** The decimal separator and the fraction digits; empty for a currency without minor units. */
  readonly fraction: string;
  readonly trail: string;
}

/** `formatAmount` in three parts, so the decimals can read quieter than the whole units. */
export function formatAmountParts(minor: string, currency: string, locale: string): AmountParts {
  const pieces = amountPieces(minor, currency, locale);
  const decimal = pieces.findIndex(({ type }) => type === 'decimal');
  const join = (from: number, to?: number) =>
    pieces
      .slice(from, to)
      .map(({ value }) => value)
      .join('');
  if (decimal === -1) return { lead: join(0), fraction: '', trail: '' };
  const end = pieces.findIndex(({ type }, index) => index > decimal && type !== 'fraction');
  const after = end === -1 ? pieces.length : end;
  return { lead: join(0, decimal), fraction: join(decimal, after), trail: join(after) };
}

const isoDay = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcDate(day: string): Date {
  const match = isoDay.exec(day);
  if (match === null) throw new RangeError('A day must be written as YYYY-MM-DD.');
  const [, year = '', month = '', date = ''] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(date)));
}

/** `"2026-11-18"` → `"18 Nov"`; the year shows only when it differs from `today`'s. */
export function formatDay(day: string, locale: string, today: string): string {
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  }).format(utcDate(day));
}

/** `"2027-12"` → `"December 2027"` (`long`) or `"Dec 2027"` (`short`). */
export function formatMonth(month: string, locale: string, style: 'long' | 'short'): string {
  return new Intl.DateTimeFormat(locale, { month: style, year: 'numeric', timeZone: 'UTC' }).format(utcDate(`${month.slice(0, 7)}-01`));
}

/** `"2027-12"` → `"December"` (`long`) or `"Dec"` (`short`), without the year. */
export function formatMonthName(month: string, locale: string, style: 'long' | 'short'): string {
  return new Intl.DateTimeFormat(locale, { month: style, timeZone: 'UTC' }).format(utcDate(`${month.slice(0, 7)}-01`));
}

/** `"2026-12-17"` → `"17 December"`. */
export function formatDayMonth(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(utcDate(day));
}

/** `"2026-12-17"` → `"Thursday, 17 December"`; the year shows only when it differs from `today`'s. */
export function formatWeekdayDay(day: string, locale: string, today: string): string {
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  }).format(utcDate(day));
}

/** `"2026-12-17"` → `"Thu"`. */
export function formatWeekday(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(utcDate(day));
}

const fullDay = { day: 'numeric', month: 'short', year: 'numeric' } as const satisfies Intl.DateTimeFormatOptions;

/** `"2026-11-18"` → `"18 Nov 2026"`, always with the year. */
export function formatFullDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { ...fullDay, timeZone: 'UTC' }).format(utcDate(day));
}

/** The day of `instant` on this device's calendar, with the year: `"2 Sep 2026"`. */
export function formatInstantDay(instant: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, fullDay).format(new Date(instant));
}

/** `instant` on this device's calendar and clock: `"14 Dec 2026, 06:00"`. */
export function formatInstant(instant: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(instant));
}

const relativeSteps: readonly { readonly unit: Intl.RelativeTimeFormatUnit; readonly seconds: number }[] = [
  { unit: 'day', seconds: 86_400 },
  { unit: 'hour', seconds: 3_600 },
  { unit: 'minute', seconds: 60 },
];

/** How long ago `instant` was, seen from `now`: `"12 minutes ago"`, `"yesterday"`, `"now"`. */
export function formatRelative(instant: string, now: Date, locale: string): string {
  const elapsed = Math.max(0, Math.floor((now.getTime() - Date.parse(instant)) / 1000));
  const words = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const { unit, seconds } of relativeSteps) {
    if (elapsed >= seconds) return words.format(-Math.floor(elapsed / seconds), unit);
  }
  return words.format(0, 'second');
}

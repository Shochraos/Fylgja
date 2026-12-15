// How amounts and dates read on screen: the user's locale, the account
// currency, a true minus sign, and dates without the year when it is this year.
// Amounts arrive as minor-unit strings and never pass through a float.

const minusSign = '\u2212';

const minorUnits = /^(-?)(\d+)$/;

/** Fraction digits of a currency in a locale, e.g. 2 for EUR, 0 for JPY. */
function fractionDigitsOf(currency: string, locale: string): number {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/** `"-123456"`, `"EUR"`, `"en"` → `"−€1,234.56"`. */
export function formatAmount(minor: string, currency: string, locale: string): string {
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

  return parts
    .map((part) => {
      if (part.type === 'fraction') return fraction;
      if (part.type === 'plusSign' || part.type === 'minusSign') return minusSign;
      return part.value;
    })
    .join('');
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

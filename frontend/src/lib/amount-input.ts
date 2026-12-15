import { fractionDigitsOf } from './currency-digits';

// An amount typed in the user's locale, read into exact minor units as a
// string: the decimal separator with which the locale writes amounts of that
// currency, its group separator only between groups of three digits, at most the currency's fraction digits, and an
// optional leading minus sign (`-` or `−`). The digits never pass through a
// float; `BigInt` only checks the bound and drops leading zeros.

export type AmountProblem = 'empty' | 'format' | 'fraction' | 'range';

export type AmountInput = { readonly minor: string } | { readonly problem: AmountProblem };

/** The largest magnitude the API takes, in minor units (`maxAmountMagnitude` in backend/src/manual-accounts/manual-limits.ts). */
export const maxAmountMinor = 10n ** 15n;

export interface NumberSeparators {
  readonly group: string;
  readonly decimal: string;
}

const minusSigns = ['-', '\u2212'];

/** Spaces a locale may group digits with; a user types a plain space for any of them. */
const spaceGroups = /^[\u0020\u00a0\u202f]$/;

const digits = /^\d+$/;

/**
 * The decimal and group separators `locale` writes amounts of `currency` with,
 * from a sample amount. They follow the currency format, not the plain number
 * format, because the two can differ (Chromium writes `en-DE` numbers as
 * 1.234,5 and euro amounts as €1,234.50), and the user types what the app shows.
 */
export function separatorsOf(locale: string, currency: string): NumberSeparators {
  const parts = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).formatToParts(1234567.5);
  return {
    group: parts.find(({ type }) => type === 'group')?.value ?? ',',
    decimal: parts.find(({ type }) => type === 'decimal')?.value ?? '.',
  };
}

/** The whole part's digits: plain digits, or 1 to 3 digits followed by groups of exactly three. */
function wholeDigits(whole: string, group: string): string | undefined {
  if (digits.test(whole)) return whole;
  const groups = spaceGroups.test(group) ? whole.split(/[\u0020\u00a0\u202f]/) : whole.split(group);
  const [first = '', ...rest] = groups;
  if (rest.length === 0 || !/^\d{1,3}$/.test(first) || rest.some((part) => !/^\d{3}$/.test(part))) return undefined;
  return groups.join('');
}

/** `text` as minor units of `currency`, or why it is not an amount. */
export function parseAmountInput(text: string, locale: string, currency: string): AmountInput {
  const trimmed = text.trim();
  if (trimmed === '') return { problem: 'empty' };
  const negative = minusSigns.some((sign) => trimmed.startsWith(sign));
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const { group, decimal } = separatorsOf(locale, currency);
  const [whole = '', fraction, extra] = unsigned.split(decimal);
  if (extra !== undefined) return { problem: 'format' };
  // “,5” reads as 0,5; a separator with nothing after it is not an amount.
  const wholePart = whole === '' && fraction !== undefined ? '0' : wholeDigits(whole, group);
  if (wholePart === undefined || (fraction !== undefined && !digits.test(fraction))) return { problem: 'format' };
  const places = fractionDigitsOf(currency, locale);
  if (fraction !== undefined && fraction.length > places) return { problem: 'fraction' };
  const minor = BigInt(wholePart + (fraction ?? '').padEnd(places, '0'));
  if (minor > maxAmountMinor) return { problem: 'range' };
  return { minor: negative && minor !== 0n ? `-${minor}` : `${minor}` };
}

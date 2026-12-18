import { parseAmountInput, separatorsOf } from './amount-input';
import { amountProblemMessage } from './amount-messages';
import { fractionDigitsOf } from './currency-digits';
import { formatAmount } from './format';

// An amount the forecast writes take, typed in the user's locale: a planned
// event's size and the income and cash-warning assumptions. The shared reader
// parses it; the forecast's own bounds come on top, because its writes take
// at most 10^12 minor units and no sign (an event's direction is its own
// control). The text a field shows is written the same way back.

/** The largest amount the forecast writes take, in minor units (`maxForecastAmount` in backend/src/forecast/forecast-settings-input.ts). */
export const maxForecastAmountMinor = 10n ** 12n;

/** A leading minus sign, `-` or `−`. */
const signed = /^[-\u2212]/;

export type ForecastAmountInput = { readonly minor: string } | { readonly message: string };

/** `text` as minor units of `currency` from 0 (or from 1, when `zero` is refused) to the forecast's bound, or what to tell the user. */
export function readForecastAmount(text: string, locale: string, currency: string, zero: 'allowed' | 'refused'): ForecastAmountInput {
  const tooLarge = { message: `Enter at most ${formatAmount(maxForecastAmountMinor.toString(), currency, locale)}.` };
  const parsed = parseAmountInput(text, locale, currency);
  if ('problem' in parsed && parsed.problem !== 'range') return { message: amountProblemMessage(parsed.problem, locale, currency) };
  // The typed sign first: the reader drops it on zero and reports a huge negative as too large.
  if (signed.test(text.trim())) return { message: 'Enter an amount without a sign.' };
  if ('problem' in parsed || BigInt(parsed.minor) > maxForecastAmountMinor) return tooLarge;
  if (zero === 'refused' && parsed.minor === '0') return { message: 'Enter an amount above 0.' };
  return { minor: parsed.minor };
}

/**
 * A non-negative amount of `minor` units as the user types it, without the currency: `"250000"` → `"2,500.00"` in
 * en-DE, `"2.500,00"` in de-DE. Groups of three with the currency format's separators, which the reader accepts back.
 */
export function forecastAmountText(minor: string, currency: string, locale: string): string {
  const { group, decimal } = separatorsOf(locale, currency);
  const places = fractionDigitsOf(currency, locale);
  const digits = minor.replace('-', '').padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places).replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return places === 0 ? whole : `${whole}${decimal}${digits.slice(digits.length - places)}`;
}

/** The symbol `locale` writes `currency` with: `"€"`, `"CHF"`. */
export function currencySymbol(currency: string, locale: string): string {
  return (
    new Intl.NumberFormat(locale, { style: 'currency', currency }).formatToParts(0).find(({ type }) => type === 'currency')?.value ??
    currency
  );
}

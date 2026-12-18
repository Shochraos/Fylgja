import { fractionDigitsOf } from './currency-digits';

// An amount in compact form for ranges and chart axes: whole units rounded
// half away from zero in `bigint`, then written by `Intl` with a true minus
// sign (`"€96.2K"`, `"−€850"`). The amount never passes through a float.

/** `"9620049"`, `"EUR"`, `"en"` → `"€96.2K"`. */
export function compactAmount(minor: string, currency: string, locale: string): string {
  const unit = 10n ** BigInt(fractionDigitsOf(currency, locale));
  const value = BigInt(minor);
  const magnitude = value < 0n ? -value : value;
  const whole = (magnitude * 2n + unit) / (2n * unit);
  return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 })
    .format(value < 0n ? -whole : whole)
    .replace('-', '\u2212');
}

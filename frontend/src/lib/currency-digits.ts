/** Fraction digits of a currency in a locale, e.g. 2 for EUR, 0 for JPY, 3 for KWD. */
export function fractionDigitsOf(currency: string, locale: string): number {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

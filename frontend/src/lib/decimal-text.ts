// A quantity of securities as the screen shows it. It arrives as a decimal
// string and never passes through a float, so every digit stays as the bank
// reported it.

const decimal = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * `"1234.5"` → `"1,234.5"` in `en-DE`, `"1.234,5"` in `de-DE`: with the separators of an amount, because a locale such
 * as `en-DE` writes plain numbers with others, and a quantity stands beside amounts.
 */
export function formatDecimal(value: string, locale: string): string {
  const match = decimal.exec(value);
  if (match === null) throw new RangeError('A quantity must be a decimal number.');
  const [, sign = '', whole = '0', fraction = ''] = match;
  const parts = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).formatToParts(BigInt(whole));
  const digits = parts.filter(({ type }) => type === 'integer' || type === 'group').map((part) => part.value);
  const point = parts.find(({ type }) => type === 'decimal')?.value ?? '.';
  return `${sign === '' ? '' : '\u2212'}${digits.join('')}${fraction === '' ? '' : `${point}${fraction}`}`;
}

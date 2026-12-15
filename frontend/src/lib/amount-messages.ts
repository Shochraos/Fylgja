import { type AmountProblem, maxAmountMinor, separatorsOf } from './amount-input';
import { fractionDigitsOf } from './currency-digits';
import { formatAmount } from './format';

// What to tell a user whose typed amount was refused, with an example written
// the way their locale writes amounts.

/** `1.234,56` in de-DE, `1,234.56` in en-GB, `1,234` for a currency without fraction digits. */
function exampleOf(locale: string, currency: string): string {
  const { group, decimal } = separatorsOf(locale, currency);
  const places = fractionDigitsOf(currency, locale);
  const fraction = '5678'.slice(0, places);
  return places === 0 ? `1${group}234` : `1${group}234${decimal}${fraction}`;
}

export function amountProblemMessage(problem: AmountProblem, locale: string, currency: string): string {
  switch (problem) {
    case 'empty':
      return 'Enter an amount.';
    case 'format':
      return `Enter an amount such as ${exampleOf(locale, currency)}.`;
    case 'fraction': {
      const places = fractionDigitsOf(currency, locale);
      return places === 0
        ? `${currency} amounts have no decimal places. Enter a whole amount such as ${exampleOf(locale, currency)}.`
        : `Use at most ${places} decimal places, such as ${exampleOf(locale, currency)}.`;
    }
    case 'range':
      return `Enter an amount of at most ${formatAmount(maxAmountMinor.toString(), currency, locale)}.`;
  }
}

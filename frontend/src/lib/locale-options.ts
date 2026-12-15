import { formatAmount, formatFullDay } from './format';
import type { Me } from './session';

// The languages and regions a user can choose, each with an example of how
// amounts and dates read in it, built from `Intl` in that locale.

export type Locale = Me['preferences']['locale'];

const localeLabels: Readonly<Record<Locale, string>> = {
  'en-DE': 'English (Germany)',
  'en-GB': 'English (United Kingdom)',
  'en-US': 'English (United States)',
  'de-DE': 'Deutsch (Deutschland)',
};

export const locales = Object.keys(localeLabels) as readonly Locale[];

export const isLocale = (value: string): value is Locale => Object.hasOwn(localeLabels, value);

export function localeLabel(locale: Locale): string {
  return localeLabels[locale];
}

/** `"Amounts look like €1,234.56 and dates like 18 Nov 2026"` in `locale`. */
export function localeExample(locale: Locale): string {
  return `Amounts look like ${formatAmount('123456', 'EUR', locale)} and dates like ${formatFullDay('2026-11-18', locale)}`;
}

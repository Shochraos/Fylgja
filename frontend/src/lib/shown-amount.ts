import { useCallback } from 'react';
import { formatAmount } from './format';
import { useLocale } from './locale';
import { useMe } from './session';

// How an amount reads on the dashboard: formatted in the user's locale, or
// masked when the user hides amounts. Every amount the page shows goes through
// `useShownAmount`, so the hide-amounts switch reaches all of them.

export const hiddenAmount = '••••';

/** Whether the user hides amounts; `true` until the user is known, so nothing shows early. */
export function useAmountsHidden(): boolean {
  return useMe().data?.preferences.hideAmounts ?? true;
}

/** Formats `minor` units of `currency`, or answers `••••` while amounts are hidden. */
export function useShownAmount(): (minor: string, currency: string) => string {
  const hidden = useAmountsHidden();
  const locale = useLocale();
  return useCallback((minor, currency) => (hidden ? hiddenAmount : formatAmount(minor, currency, locale)), [hidden, locale]);
}

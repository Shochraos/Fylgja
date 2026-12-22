import type { BoundType, CardType, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { ViewPage } from '../view-options';

// The card catalogue of each page: names, width limits and size steps. The
// frontend owns these limits (the backend checks generic bounds only) and
// clamps stored layouts to them on read, so a later, tighter limit never
// invalidates stored data.

/** Columns of the wide grid; the backend checks the same bound. */
export const gridColumns = 10;

/**
 * The card types bound to an item, whose ID stands in the card's field of the type's own name. A page may show each of
 * them more than once, each time on another item; every other type shows once. The texts head the item picker and name
 * the card menu's entry.
 */
export const boundCardTexts: Readonly<Record<BoundType, { readonly choose: string; readonly change: string }>> = {
  account: { choose: 'Choose an account', change: 'Change account' },
  depot: { choose: 'Choose a depot', change: 'Change depot' },
  category: { choose: 'Choose a category', change: 'Change category' },
};

export function isBoundType(type: string): type is BoundType {
  return Object.hasOwn(boundCardTexts, type);
}

export type SizeName = 'Small' | 'Medium' | 'Large';

export interface CardTypeInfo {
  readonly name: string;
  /** Columns of the wide grid: the allowed range and the width of a newly added card. */
  readonly widths: { readonly min: number; readonly max: number; readonly default: number };
  /** Size steps: Small, Medium and Large, or Small and Large. */
  readonly steps: 2 | 3;
  readonly defaultStep: number;
  /** Shown only to a user who owns a bank account. */
  readonly needsOwnedAccount: boolean;
}

function info(name: string, min: number, defaultWidth: number, steps: 2 | 3, more: Partial<CardTypeInfo> = {}): CardTypeInfo {
  return {
    name,
    widths: { min, max: gridColumns, default: defaultWidth },
    steps,
    defaultStep: 1,
    needsOwnedAccount: false,
    ...more,
  };
}

export const pageCardTypes: { readonly [P in ViewPage]: { readonly [T in CardType<P>]: CardTypeInfo } } = {
  dashboard: {
    cashBalance: info('Cash balance', 5, 10, 3),
    netWorth: info('Net worth', 4, 4, 3),
    banks: info('Banks and accounts', 4, 6, 2),
    comingUp: info('Coming up', 4, 4, 3, { needsOwnedAccount: true }),
    recentTransactions: info('Recent transactions', 4, 10, 3, { defaultStep: 0, needsOwnedAccount: true }),
    account: info('Account', 4, 5, 3, { needsOwnedAccount: true }),
    depot: info('Depot', 4, 5, 3),
    monthSpending: info('Spending this month', 4, 5, 3, { needsOwnedAccount: true }),
    category: info('Category', 4, 5, 3, { needsOwnedAccount: true }),
    toSort: info('To sort', 4, 4, 2, { defaultStep: 0, needsOwnedAccount: true }),
    netWorthForecast: info('Net worth forecast', 5, 5, 3, { needsOwnedAccount: true }),
  },
  categories: {
    spendingCharts: info('Where the money went', 5, 10, 3),
    transactions: info('Transactions', 6, 10, 3),
  },
  forecast: {
    summary: info('Forecast summary', 5, 10, 3),
    months: info('Month by month', 4, 10, 2),
    calendar: info('Calendar', 6, 10, 2),
  },
};

/** The catalogue entry of `type` on `page`; `undefined` for a type the page does not have. */
export function pageCardType(page: ViewPage, type: string): CardTypeInfo | undefined {
  const types: Readonly<Record<string, CardTypeInfo>> = pageCardTypes[page];
  return Object.hasOwn(types, type) ? types[type] : undefined;
}

/** The catalogue entry of `type` on any page: type names are unique across pages. */
export function cardTypeInfo(type: string): CardTypeInfo | undefined {
  for (const page of Object.keys(pageCardTypes) as ViewPage[]) {
    const found = pageCardType(page, type);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A card's name in labels and announcements: a bound card is named by its item's label. */
export function cardName(card: Pick<LayoutCard, 'type'>, itemLabel?: string): string {
  if (isBoundType(card.type) && itemLabel !== undefined) return itemLabel;
  return cardTypeInfo(card.type)?.name ?? card.type;
}

/** The name of size step `step` of `type`: Small, Medium and Large, or Small and Large on a two-step type. */
export function stepName(type: string, step: number): SizeName {
  if (step <= 0) return 'Small';
  const steps = cardTypeInfo(type)?.steps ?? 3;
  return step >= steps - 1 ? 'Large' : 'Medium';
}

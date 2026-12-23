import type { BoundType, CardType, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { ViewPage } from '../view-options';

// The card catalogue of each page: names, limits of width and height, and the
// size steps. The frontend owns these limits (the backend checks generic bounds
// only) and clamps stored layouts to them on read, so a later, tighter limit
// never invalidates stored data.

/** Columns of the wide grid; the backend checks the same bound. */
export const gridColumns = 10;

/** The most rows a card may be high; the backend checks the same bound. A row is as high as the gap between cards. */
export const maxRows = 300;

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

export interface CardTypeInfo {
  readonly name: string;
  /** Columns of the wide grid: the allowed range and the width of a newly added card. */
  readonly widths: { readonly min: number; readonly max: number; readonly default: number };
  /**
   * Rows of the wide grid: the lowest height at which the title and the main figure show at every allowed width, and the
   * height of a newly added card.
   */
  readonly rows: { readonly min: number; readonly default: number };
  /** How many sizes the card has where it follows its content: on one column and until its height is set. */
  readonly steps: 2 | 3;
  readonly defaultStep: number;
  /**
   * The size a card of a set height shows: the largest where the size sets how many entries the card loads, else the
   * usual one, whose chart height Fit to content aims at.
   */
  readonly setStep: number;
  /** Shown only to a user who owns a bank account. */
  readonly needsOwnedAccount: boolean;
}

/** `widths` and `rows` hold the smallest and the default value. */
function info(
  name: string,
  widths: readonly [number, number],
  rows: readonly [number, number],
  steps: 2 | 3,
  more: Partial<CardTypeInfo> = {},
): CardTypeInfo {
  return {
    name,
    widths: { min: widths[0], max: gridColumns, default: widths[1] },
    rows: { min: rows[0], default: rows[1] },
    steps,
    defaultStep: 1,
    setStep: 1,
    needsOwnedAccount: false,
    ...more,
  };
}

export const pageCardTypes: { readonly [P in ViewPage]: { readonly [T in CardType<P>]: CardTypeInfo } } = {
  dashboard: {
    cashBalance: info('Cash balance', [5, 10], [8, 16], 3),
    netWorth: info('Net worth', [4, 4], [6, 15], 3),
    banks: info('Banks and accounts', [4, 6], [6, 20], 2),
    comingUp: info('Coming up', [4, 4], [7, 14], 3, { setStep: 2, needsOwnedAccount: true }),
    recentTransactions: info('Recent transactions', [4, 10], [7, 13], 3, { defaultStep: 0, setStep: 2, needsOwnedAccount: true }),
    account: info('Account', [4, 5], [8, 21], 3, { setStep: 2, needsOwnedAccount: true }),
    depot: info('Depot', [4, 5], [6, 14], 3, { setStep: 2 }),
    monthSpending: info('Spending this month', [4, 5], [14, 21], 3, { needsOwnedAccount: true }),
    category: info('Category', [4, 5], [6, 14], 3, { needsOwnedAccount: true }),
    toSort: info('To sort', [4, 4], [4, 7], 2, { defaultStep: 0, needsOwnedAccount: true }),
    netWorthForecast: info('Net worth forecast', [5, 5], [6, 15], 3, { needsOwnedAccount: true }),
  },
  categories: {
    spendingCharts: info('Where the money went', [5, 10], [12, 13], 3),
    transactions: info('Transactions', [6, 10], [14, 24], 3, { setStep: 2 }),
  },
  forecast: {
    summary: info('Forecast summary', [5, 10], [8, 20], 3),
    months: info('Month by month', [4, 10], [10, 23], 2),
    calendar: info('Calendar', [6, 10], [8, 24], 2),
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

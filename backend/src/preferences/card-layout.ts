import { z } from 'zod';
import type { ViewPage } from './view-pages';

// The card layout of a page's view options: which cards a page shows, where
// on its 10-column grid (`cards`, `y` a row slot rather than pixels) and in
// which order on one column (`narrow`). `null` stands for the page's default
// layout, which the backend owns and serves. Writes are checked against the
// generic bounds below only; per-type widths and steps belong to the frontend,
// which clamps them on read. Reads are forgiving: a layout that fails the
// schema reads as `null`, and a card the page no longer has, or an Account
// card on an account the user no longer owns, is dropped.

export const gridColumns = 10;
export const maxCards = 24;
export const maxAccountCards = 10;
export const maxStep = 2;

export const cardTypes = {
  dashboard: ['cashBalance', 'netWorth', 'banks', 'comingUp', 'recentTransactions', 'account'],
  categories: ['spendingCharts', 'transactions'],
  forecast: ['summary', 'months', 'calendar'],
} as const;

export type CardType<P extends ViewPage> = (typeof cardTypes)[P][number];

export type LayoutCard = { id: string; type: string; x: number; y: number; w: number; step: number; account?: string | undefined };

export type CardLayout = { cards: LayoutCard[]; narrow: string[] };

/** The one card type a page may show more than once, each time on another account. */
const accountType = 'account';

const cardId = z.string().regex(/^[a-z0-9-]{1,40}$/);

function cardSchema<const T extends readonly [string, ...string[]]>(types: T) {
  return z.strictObject({
    id: cardId,
    type: z.enum(types),
    x: z
      .number()
      .int()
      .min(0)
      .max(gridColumns - 1),
    y: z
      .number()
      .int()
      .min(0)
      .max(maxCards - 1),
    w: z.number().int().min(1).max(gridColumns),
    step: z.number().int().min(0).max(maxStep),
    account: z
      .guid()
      .transform((id) => id.toLowerCase())
      .optional(),
  });
}

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

function overlap(a: LayoutCard, b: LayoutCard): boolean {
  return a.y === b.y && a.x < b.x + b.w && b.x < a.x + a.w;
}

function badAccountCards(cards: readonly LayoutCard[]): boolean {
  const accountCards = cards.filter((card) => card.type === accountType);
  const accounts = accountCards.flatMap((card) => (card.account === undefined ? [] : [card.account]));
  return (
    accountCards.length > maxAccountCards ||
    accounts.length !== accountCards.length ||
    hasDuplicates(accounts) ||
    cards.some((card) => card.type !== accountType && card.account !== undefined)
  );
}

/** Whether `narrow` lists each card once; as many distinct ids as cards also means no two cards share an id. */
function sameIds(narrow: readonly string[], cards: readonly LayoutCard[]): boolean {
  const ids = new Set(cards.map((card) => card.id));
  return narrow.length === cards.length && !hasDuplicates(narrow) && narrow.every((id) => ids.has(id));
}

/** Whether `layout` breaks a rule that the field bounds alone cannot state. */
function breaksLayoutRules({ cards, narrow }: CardLayout): boolean {
  const singleTypes = cards.filter((card) => card.type !== accountType).map((card) => card.type);
  return (
    hasDuplicates(singleTypes) ||
    badAccountCards(cards) ||
    cards.some((card) => card.x + card.w > gridColumns) ||
    cards.some((card, index) => cards.slice(index + 1).some((other) => overlap(card, other))) ||
    !sameIds(narrow, cards)
  );
}

function pageLayoutSchema<const T extends readonly [string, ...string[]]>(types: T) {
  return z
    .strictObject({ cards: z.array(cardSchema(types)).max(maxCards), narrow: z.array(cardId).max(maxCards) })
    .refine((layout) => !breaksLayoutRules(layout), { message: 'The card layout breaks a layout rule.' });
}

const pageLayouts = {
  dashboard: pageLayoutSchema(cardTypes.dashboard),
  categories: pageLayoutSchema(cardTypes.categories),
  forecast: pageLayoutSchema(cardTypes.forecast),
};

export type PageLayout<P extends ViewPage> = z.output<(typeof pageLayouts)[P]>;

const nullableLayouts = {
  dashboard: pageLayouts.dashboard.nullable(),
  categories: pageLayouts.categories.nullable(),
  forecast: pageLayouts.forecast.nullable(),
};

/** The stored `layout` field of `page`: a checked layout, or `null` for the default. */
export function layoutSchema<P extends ViewPage>(page: P): (typeof nullableLayouts)[P] {
  return nullableLayouts[page];
}

/** The default cards of each page in reading order: type, id, column, row slot, width and size step. */
const defaultCards: { [P in ViewPage]: readonly (readonly [CardType<P>, string, number, number, number, number])[] } = {
  dashboard: [
    ['cashBalance', 'cash-balance', 0, 0, 10, 1],
    ['netWorth', 'net-worth', 0, 1, 4, 1],
    ['banks', 'banks', 4, 1, 6, 1],
    ['comingUp', 'coming-up', 0, 2, 4, 1],
    ['recentTransactions', 'recent-transactions', 0, 3, 10, 0],
  ],
  categories: [
    ['spendingCharts', 'spending-charts', 0, 0, 10, 1],
    ['transactions', 'transactions', 0, 1, 10, 1],
  ],
  forecast: [
    ['summary', 'summary', 0, 0, 10, 1],
    ['months', 'months', 0, 1, 10, 1],
    ['calendar', 'calendar', 0, 2, 10, 1],
  ],
};

export function defaultLayout<P extends ViewPage>(page: P): PageLayout<P> {
  const cards = defaultCards[page].map(([type, id, x, y, w, step]) => ({ id, type, x, y, w, step }));
  return { cards, narrow: cards.map((card) => card.id) } as PageLayout<P>;
}

type StoredFields = Readonly<Record<string, unknown>>;

function fieldsOf(value: unknown): StoredFields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as StoredFields) : {};
}

/** Fylgja 1.0 stored `sections` on the dashboard; a section switched off reads as the default without its card. */
function fromSections(stored: StoredFields): PageLayout<'dashboard'> | null {
  const sections = fieldsOf(stored.sections);
  const hidden = (['recentTransactions', 'comingUp'] as const).filter((type) => sections[type] === false);
  if (hidden.length === 0) return null;
  const layout = defaultLayout('dashboard');
  const cards = layout.cards.filter((card) => !hidden.some((type) => type === card.type));
  return { cards, narrow: cards.map((card) => card.id) };
}

/** Whether a stored card is one the page can still show this user: a type it has, an Account card on an owned account. */
function shownCard(page: ViewPage, card: StoredFields, owned: ReadonlySet<string>): boolean {
  const types: readonly unknown[] = cardTypes[page];
  if (!types.includes(card.type)) return false;
  return card.type !== accountType || (typeof card.account === 'string' && owned.has(card.account.toLowerCase()));
}

/** The stored layout without the cards the page cannot show, in `cards` and `narrow` alike. */
function withoutHiddenCards(page: ViewPage, stored: unknown, owned: ReadonlySet<string>): unknown {
  const { cards, narrow } = fieldsOf(stored);
  if (!Array.isArray(cards) || !Array.isArray(narrow)) return stored;
  const dropped = new Set<unknown>();
  const kept = cards.filter((card: unknown) => {
    const fields = fieldsOf(card);
    if (card !== fields || shownCard(page, fields, owned)) return true;
    dropped.add(fields.id);
    return false;
  });
  return { ...fieldsOf(stored), cards: kept, narrow: narrow.filter((id: unknown) => !dropped.has(id)) };
}

/**
 * The layout of `page` from its stored options: `null` when none is stored (after the 1.0 mapping on the dashboard)
 * or the stored one fails the schema once the cards the page cannot show are dropped.
 */
export function readLayout<P extends ViewPage>(page: P, stored: StoredFields, owned: ReadonlySet<string>): PageLayout<P> | null {
  if (!Object.hasOwn(stored, 'layout')) return page === 'dashboard' ? (fromSections(stored) as PageLayout<P> | null) : null;
  const parsed = layoutSchema(page).safeParse(withoutHiddenCards(page, stored.layout, owned));
  return parsed.success ? (parsed.data as PageLayout<P> | null) : null;
}

/** The accounts the Account cards of `layout` show. */
export function layoutAccounts(layout: CardLayout | null): string[] {
  return layout?.cards.flatMap((card) => (card.account === undefined ? [] : [card.account])) ?? [];
}

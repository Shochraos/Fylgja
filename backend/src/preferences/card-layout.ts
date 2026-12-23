import { z } from 'zod';
import type { ViewPage } from './view-pages';

// The card layout of a page's view options: which cards a page shows, where
// on its 10-column grid (`cards`, `y` a row slot rather than pixels) and in
// which order on one column (`narrow`). `null` stands for the page's default
// layout, which the backend owns and serves. A card is `h` rows high on the
// wide grid; without `h`, and always on one column, it is as high as what it
// shows at its size `step`, as in the layouts Fylgja 1.1 saved. Writes are
// checked against the generic bounds below only; per-type widths, heights and
// steps belong to the frontend, which clamps them on read. Reads are forgiving: a layout that fails the
// schema reads as `null`, and a card of a type the page no longer has, or one
// bound to an item it can no longer show this user, is dropped.

export const gridColumns = 10;
export const maxCards = 24;
export const maxBoundCards = 10;
export const maxStep = 2;
/** Rows a card may be high; Transactions with a page of 50 rows at its narrowest width needs about half of them. */
export const maxRows = 300;

export const cardTypes = {
  dashboard: [
    'cashBalance',
    'netWorth',
    'banks',
    'comingUp',
    'recentTransactions',
    'account',
    'depot',
    'monthSpending',
    'category',
    'toSort',
    'netWorthForecast',
  ],
  categories: ['spendingCharts', 'transactions'],
  forecast: ['summary', 'months', 'calendar'],
} as const;

export type CardType<P extends ViewPage> = (typeof cardTypes)[P][number];

/**
 * The card types bound to an item, whose ID stands in the field of the type's own name. A page may show each of them
 * more than once, each time on another item; every other type shows once.
 */
const boundTypes = ['account', 'depot', 'category'] as const;

export type BoundType = (typeof boundTypes)[number];

/** Per bound type, the IDs of the items its cards may show one user. */
export type LayoutItems = Readonly<Record<BoundType, ReadonlySet<string>>>;

export type LayoutCard = { id: string; type: string; x: number; y: number; w: number; step: number; h?: number | undefined } & {
  [T in BoundType]?: string | undefined;
};

export type CardLayout = { cards: LayoutCard[]; narrow: string[] };

function isBoundType(type: unknown): type is BoundType {
  return boundTypes.some((bound) => bound === type);
}

const cardId = z.string().regex(/^[a-z0-9-]{1,40}$/);

const itemId = z
  .guid()
  .transform((id) => id.toLowerCase())
  .optional();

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
    h: z.number().int().min(1).max(maxRows).optional(),
    account: itemId,
    depot: itemId,
    category: itemId,
  });
}

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

function overlap(a: LayoutCard, b: LayoutCard): boolean {
  return a.y === b.y && a.x < b.x + b.w && b.x < a.x + a.w;
}

/** Whether the cards of `type` are too many, lack their item or share one, or another card has the field of `type`. */
function badlyBound(cards: readonly LayoutCard[], type: BoundType): boolean {
  const ofType = cards.filter((card) => card.type === type);
  const items = ofType.flatMap((card) => card[type] ?? []);
  return (
    ofType.length > maxBoundCards ||
    items.length !== ofType.length ||
    hasDuplicates(items) ||
    cards.some((card) => card.type !== type && card[type] !== undefined)
  );
}

/** Whether `narrow` lists each card once; as many distinct ids as cards also means no two cards share an id. */
function sameIds(narrow: readonly string[], cards: readonly LayoutCard[]): boolean {
  const ids = new Set(cards.map((card) => card.id));
  return narrow.length === cards.length && !hasDuplicates(narrow) && narrow.every((id) => ids.has(id));
}

/** Whether `layout` breaks a rule that the field bounds alone cannot state. */
function breaksLayoutRules({ cards, narrow }: CardLayout): boolean {
  const singleTypes = cards.map((card) => card.type).filter((type) => !isBoundType(type));
  return (
    hasDuplicates(singleTypes) ||
    boundTypes.some((type) => badlyBound(cards, type)) ||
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

/** Whether a stored card is one the page can still show this user: of a type it has and, when bound, on one of `items`. */
function shownCard(page: ViewPage, card: StoredFields, items: LayoutItems): boolean {
  const { type } = card;
  const types: readonly unknown[] = cardTypes[page];
  if (!types.includes(type)) return false;
  if (!isBoundType(type)) return true;
  const item = card[type];
  return typeof item === 'string' && items[type].has(item.toLowerCase());
}

/** The stored layout without the cards the page cannot show, in `cards` and `narrow` alike. */
function withoutHiddenCards(page: ViewPage, stored: unknown, items: LayoutItems): unknown {
  const { cards, narrow } = fieldsOf(stored);
  if (!Array.isArray(cards) || !Array.isArray(narrow)) return stored;
  const dropped = new Set<unknown>();
  const kept = cards.filter((card: unknown) => {
    const fields = fieldsOf(card);
    if (card !== fields || shownCard(page, fields, items)) return true;
    dropped.add(fields.id);
    return false;
  });
  return { ...fieldsOf(stored), cards: kept, narrow: narrow.filter((id: unknown) => !dropped.has(id)) };
}

/**
 * The layout of `page` from its stored options: `null` when none is stored (after the 1.0 mapping on the dashboard)
 * or the stored one fails the schema once the cards the page cannot show are dropped.
 */
export function readLayout<P extends ViewPage>(page: P, stored: StoredFields, items: LayoutItems): PageLayout<P> | null {
  if (!Object.hasOwn(stored, 'layout')) return page === 'dashboard' ? (fromSections(stored) as PageLayout<P> | null) : null;
  const parsed = layoutSchema(page).safeParse(withoutHiddenCards(page, stored.layout, items));
  return parsed.success ? (parsed.data as PageLayout<P> | null) : null;
}

/** The items the bound cards of `layout` show. */
export function boundItems(layout: CardLayout | null): { readonly type: BoundType; readonly id: string }[] {
  return layout?.cards.flatMap((card) => boundTypes.flatMap((type) => (card[type] === undefined ? [] : [{ type, id: card[type] }]))) ?? [];
}

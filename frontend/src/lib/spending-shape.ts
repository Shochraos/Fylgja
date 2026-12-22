import type { Category, SpendingTotal } from './category-reads';

export type { SpendingTotal } from './category-reads';

// Turns the spending totals of one period into the slices every chart draws
// (Share, Ranking, Over time, Map), in one currency. Sums and shares stay in
// `bigint` minor units; a share is in basis points (1/100 of a percent).
//
// A negative total (refunds above purchases, or a category the user fills with
// income) never becomes a slice: it goes to `income`, and the total, the shares
// and the small-share threshold leave it out (ruling 17). With `groupSmallShares`,
// categories under 3 % of the total join one Other slice; Uncategorized and
// Pending keep their own (ruling 10). Pending entries form one Pending slice and
// only with `includePending`.

export interface Slice {
  /** Unique within the shape: the category ID, `uncategorized`, `other` or `pending`. */
  readonly key: string;
  readonly label: string;
  /** The category of a `category` slice; `null` for the others. */
  readonly categoryId: string | null;
  /** The category's hue, 0 to 359; `null` for Uncategorized, Other and Pending (`muted-foreground`). */
  readonly hue: number | null;
  readonly kind: 'category' | 'uncategorized' | 'other' | 'pending';
  /** The net outflow in minor units; negative only in `income`. */
  readonly minor: bigint;
  /** The slice's part of `totalMinor` in basis points, rounded half up; 0 in `income`. */
  readonly share: number;
  /** The bookings (and pending entries) summed into the slice. */
  readonly count: number;
}

export interface ShapeOptions {
  readonly currency: string;
  readonly groupSmallShares: boolean;
  readonly includePending: boolean;
  /** The user's categories, for names and colours. */
  readonly categories: readonly Category[];
}

export interface SpendingShape {
  readonly currency: string;
  /** The sum of the slices: what the headline says was spent. */
  readonly totalMinor: bigint;
  /** Largest first; then Other, then Pending. */
  readonly slices: readonly Slice[];
  /** Categories with a negative total, largest income first. */
  readonly income: readonly Slice[];
  /** The category IDs that joined Other, so Over time groups the same ones. */
  readonly grouped: readonly string[];
}

/** The threshold of `groupSmallShares` in percent. */
export const smallSharePercent = 3n;

const basisPoints = 10_000n;

function shareOf(minor: bigint, total: bigint): number {
  return total === 0n ? 0 : Number((minor * basisPoints * 2n + total) / (total * 2n));
}

const byMinorDescending = (a: { readonly minor: bigint }, b: { readonly minor: bigint }) =>
  a.minor > b.minor ? -1 : a.minor < b.minor ? 1 : 0;

interface Part {
  readonly key: string;
  readonly label: string;
  readonly categoryId: string | null;
  readonly hue: number | null;
  readonly kind: Slice['kind'];
  minor: bigint;
  count: number;
}

const uncategorizedPart = (): Part => ({
  key: 'uncategorized',
  label: 'Uncategorized',
  categoryId: null,
  hue: null,
  kind: 'uncategorized',
  minor: 0n,
  count: 0,
});

export function shapeSpending(totals: readonly SpendingTotal[], options: ShapeOptions): SpendingShape {
  const named = new Map(options.categories.filter(({ builtIn }) => builtIn === null).map((category) => [category.id, category]));
  const parts = new Map<string, Part>();
  const pending: Part = { key: 'pending', label: 'Pending', categoryId: null, hue: null, kind: 'pending', minor: 0n, count: 0 };

  for (const total of totals) {
    if (total.currency !== options.currency) continue;
    const minor = BigInt(total.spentMinor);
    if (total.pending) {
      if (!options.includePending) continue;
      pending.minor += minor;
      pending.count += total.count;
      continue;
    }
    // Transfer is never spending; a category deleted since the read counts as Uncategorized.
    const category = total.categoryId === null ? undefined : named.get(total.categoryId);
    if (total.categoryId !== null && category === undefined && options.categories.some(({ id }) => id === total.categoryId)) continue;
    const key = category === undefined ? 'uncategorized' : category.id;
    const part =
      parts.get(key) ??
      (category === undefined
        ? uncategorizedPart()
        : { key, label: category.name, categoryId: category.id, hue: category.hue, kind: 'category' as const, minor: 0n, count: 0 });
    part.minor += minor;
    part.count += total.count;
    parts.set(key, part);
  }

  const positive = [...parts.values()].filter(({ minor }) => minor > 0n);
  const income = [...parts.values()].filter(({ minor }) => minor < 0n).sort((a, b) => byMinorDescending(b, a));
  const counted = options.includePending && pending.minor > 0n ? [...positive, pending] : positive;
  const totalMinor = counted.reduce((sum, { minor }) => sum + minor, 0n);

  const small = (part: Part) => options.groupSmallShares && part.kind === 'category' && part.minor * 100n < totalMinor * smallSharePercent;
  const kept = positive.filter((part) => !small(part)).sort(byMinorDescending);
  const grouped = positive.filter(small);
  const other: Part[] =
    grouped.length === 0
      ? []
      : [
          {
            key: 'other',
            label: 'Other',
            categoryId: null,
            hue: null,
            kind: 'other',
            minor: grouped.reduce((sum, { minor }) => sum + minor, 0n),
            count: grouped.reduce((sum, { count }) => sum + count, 0),
          },
        ];
  const ordered = [...kept, ...other, ...(counted.includes(pending) ? [pending] : [])];

  const slice = (part: Part, share: number): Slice => ({
    key: part.key,
    label: part.label,
    categoryId: part.categoryId,
    hue: part.hue,
    kind: part.kind,
    minor: part.minor,
    share,
    count: part.count,
  });
  return {
    currency: options.currency,
    totalMinor,
    slices: ordered.map((part) => slice(part, shareOf(part.minor, totalMinor))),
    income: income.map((part) => slice(part, 0)),
    grouped: grouped.flatMap(({ categoryId }) => (categoryId === null ? [] : [categoryId])),
  };
}

/**
 * The item with the largest `minor`, the first of equals; `undefined` for none. Other and Pending count
 * like any slice, so every chart's text alternative names the same largest slice.
 */
export function largestSlice<T extends { readonly minor: bigint }>(items: readonly T[]): T | undefined {
  return items.reduce<T | undefined>((top, item) => (top === undefined || item.minor > top.minor ? item : top), undefined);
}

/** The currencies of `totals`, alphabetical. */
export function spendingCurrencies(totals: readonly SpendingTotal[]): string[] {
  return [...new Set(totals.map(({ currency }) => currency))].sort();
}

/** The currency in which the `amount` of `totals` adds up to the most; ties alphabetical; `null` without totals. */
function largestCurrency(totals: readonly SpendingTotal[], amount: (minor: bigint) => bigint): string | null {
  const sums = new Map<string, bigint>();
  for (const { currency, spentMinor } of totals) sums.set(currency, (sums.get(currency) ?? 0n) + amount(BigInt(spentMinor)));
  let chosen: string | null = null;
  for (const currency of spendingCurrencies(totals)) {
    if (chosen === null || (sums.get(currency) ?? 0n) > (sums.get(chosen) ?? 0n)) chosen = currency;
  }
  return chosen;
}

/** The currency with the largest spending (positive totals summed); ties alphabetical; `null` without totals. */
export function chooseCurrency(totals: readonly SpendingTotal[]): string | null {
  return largestCurrency(totals, (minor) => (minor > 0n ? minor : 0n));
}

/**
 * The currency for a month beside the longer time it belongs to: the one with the largest spending in the month, else in
 * all of `totals`; without spending in either, the one with the largest amount in `totals`, whatever its sign.
 */
export function chooseMonthCurrency(month: readonly SpendingTotal[], totals: readonly SpendingTotal[]): string | null {
  const spentIn = [month, totals].find((some) => some.some(({ spentMinor }) => BigInt(spentMinor) > 0n));
  return spentIn === undefined ? largestCurrency(totals, (minor) => (minor < 0n ? -minor : minor)) : chooseCurrency(spentIn);
}

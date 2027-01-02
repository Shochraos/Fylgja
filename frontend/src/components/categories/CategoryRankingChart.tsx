import { ArrowDownRightIcon, ArrowUpRightIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Category, SpendingTotal } from '@/lib/category-reads';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { largestSlice, type Slice, type SpendingShape, shapeSpending } from '@/lib/spending-shape';
import { cn } from '@/lib/utils';
import { sliceSwatch } from './slice-style';

// Ranking: the period's slices as horizontal bars, largest first, each with its
// change against the comparison period: "no change", "new", a signed amount
// with an arrow, or "not synced" when the comparison period is not covered.
// Spending more reads as negative, spending less as positive. Categories with
// a negative total follow as income, with a plus sign (ruling 17). Bars are
// HTML: each is as wide as its part of the largest slice, and at least wide
// enough to show its colour inside the outline.

/** The comparison period's spending per slice key; `'unsynced'` when that period is not covered. */
export type Comparison = ReadonlyMap<string, bigint> | 'unsynced';

/**
 * The comparison period's spending per slice key of `shape`: each category by its ID, Uncategorized,
 * and Other as the sum of the same categories that form Other now.
 */
export function comparisonOf(
  totals: readonly SpendingTotal[],
  shape: SpendingShape,
  categories: readonly Category[],
): ReadonlyMap<string, bigint> {
  const before = shapeSpending(totals, { currency: shape.currency, groupSmallShares: false, categories });
  const byKey = new Map<string, bigint>([...before.slices, ...before.income].map((slice) => [slice.key, slice.minor]));
  const grouped = new Set(shape.grouped);
  const other = [...byKey].reduce((sum, [key, minor]) => (grouped.has(key) ? sum + minor : sum), 0n);
  return new Map([...byKey, ['other', other]]);
}

interface CategoryRankingChartProps {
  readonly shape: SpendingShape;
  readonly comparison: Comparison;
  /** "from 1 to 18 November". */
  readonly period: string;
}

/** A slice's part of the largest one in percent, for its bar's width. */
function barWidth(minor: bigint, largest: bigint): string {
  if (largest <= 0n) return '0%';
  return `${Number((minor * 10_000n) / largest) / 100}%`;
}

export function CategoryRankingChart({ shape, comparison, period }: CategoryRankingChartProps) {
  const shown = useShownAmount();
  const { slices, income, currency } = shape;
  const largest = largestSlice(slices);
  // Other is drawn last whatever its size; the ranking orders every slice by amount.
  const ranked = [...slices].sort((a, b) => (a.minor > b.minor ? -1 : a.minor < b.minor ? 1 : 0));
  const total = shown(shape.totalMinor.toString(), currency);
  const label =
    largest === undefined
      ? `Spending by category ${period}: nothing spent.`
      : `Spending by category ${period}, largest first: ${largest.label} at ${shown(largest.minor.toString(), currency)}. Total ${total}.`;

  return (
    <ul aria-label={label} className="flex flex-col divide-y text-sm">
      {ranked.map((slice) => (
        <li key={slice.key} className="grid grid-cols-2 items-center gap-x-3 gap-y-1 py-2 @2xl/card:grid-cols-12">
          <span className="min-w-0 wrap-anywhere @2xl/card:col-span-3">{slice.label}</span>
          <span className="text-right font-medium tabular-nums @2xl/card:order-3 @2xl/card:col-span-2">
            {shown(slice.minor.toString(), currency)}
          </span>
          <span className="col-span-2 h-2 overflow-hidden rounded-full bg-muted @2xl/card:order-2 @2xl/card:col-span-5">
            <span
              className={cn('block h-full w-(--bar) min-w-1 rounded-full', sliceSwatch(slice))}
              style={
                { '--bar': barWidth(slice.minor, largest?.minor ?? 0n), '--category-colour': slice.colour ?? undefined } as CSSProperties
              }
            />
          </span>
          <span className="col-span-2 text-xs tabular-nums @2xl/card:order-4 @2xl/card:col-span-2 @2xl/card:text-right">
            <Change slice={slice} comparison={comparison} currency={currency} />
          </span>
        </li>
      ))}
      {income.map((slice) => (
        <li key={slice.key} className="grid grid-cols-2 items-center gap-x-3 gap-y-1 py-2 @2xl/card:grid-cols-12">
          <span className="min-w-0 wrap-anywhere @2xl/card:col-span-3">{slice.label}</span>
          <IncomeAmount minor={-slice.minor} currency={currency} />
        </li>
      ))}
    </ul>
  );
}

function IncomeAmount({ minor, currency }: { readonly minor: bigint; readonly currency: string }) {
  const signed = useShownChange();
  return (
    <span className="text-right font-medium text-positive tabular-nums @2xl/card:order-3 @2xl/card:col-span-2 @2xl/card:col-start-9">
      {signed(minor.toString(), currency)}
    </span>
  );
}

interface ChangeProps {
  readonly slice: Slice;
  readonly comparison: Comparison;
  readonly currency: string;
}

/** The slice's change against the comparison period. */
function Change({ slice, comparison, currency }: ChangeProps) {
  const signed = useShownChange();
  if (comparison === 'unsynced') return <span className="text-muted-foreground">not synced</span>;
  const before = comparison.get(slice.key) ?? 0n;
  if (before === 0n) return <span className="text-muted-foreground">new</span>;
  const change = slice.minor - before;
  if (change === 0n) return <span className="text-muted-foreground">no change</span>;
  const more = change > 0n;
  return (
    <span className={cn('inline-flex items-center gap-0.5', more ? 'text-negative' : 'text-positive')}>
      {more ? (
        <ArrowUpRightIcon aria-hidden="true" strokeWidth={2} className="size-3.5" />
      ) : (
        <ArrowDownRightIcon aria-hidden="true" strokeWidth={2} className="size-3.5" />
      )}
      {signed(change.toString(), currency)}
    </span>
  );
}

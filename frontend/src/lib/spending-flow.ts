import type { UncategorizedIncome } from './category-reads';
import { type SpendingShape, smallSharePercent } from './spending-shape';

export type { UncategorizedIncome } from './category-reads';

// Turns one period's spending shape and its uncategorised inflow into the Flow
// view's three columns, in the shape's currency: income on the left, one Total
// in the middle, the shape's slices on the right. Both sides sum to the middle:
// what income leaves over goes to Saved on the right, what spending takes beyond
// income comes From savings on the left. Amounts stay in `bigint` minor units.
//
// Left, top to bottom: income categories largest first (with `groupSmallShares`,
// those under 3 % of the income total join one Other node), then Uncategorized
// income, Pending income (only with `includePending`) and From savings. Right:
// `shape.slices` in Share's order, then Saved.

export interface FlowNode {
  /** Unique within the flow. */
  readonly key: string;
  readonly label: string;
  readonly kind: 'category' | 'uncategorized' | 'other' | 'pending' | 'total' | 'saved' | 'fromSavings';
  /** The category's hue, 0 to 359; `null` for every other kind. */
  readonly hue: number | null;
  /** The amount in minor units, above 0 on every side node. */
  readonly minor: bigint;
  readonly side: 'left' | 'middle' | 'right';
}

export interface Flow {
  readonly left: readonly FlowNode[];
  /** Total: the larger of income and spending, which each side sums to. */
  readonly middle: FlowNode;
  readonly right: readonly FlowNode[];
  /** Every left node but From savings. */
  readonly incomeMinor: bigint;
  /** The shape's total. */
  readonly spendingMinor: bigint;
  /** Income above spending; 0 otherwise. */
  readonly savedMinor: bigint;
  /** Spending above income; 0 otherwise. */
  readonly shortfallMinor: bigint;
}

export interface FlowOptions {
  readonly includePending: boolean;
  readonly groupSmallShares: boolean;
}

const sum = (nodes: readonly { readonly minor: bigint }[]) => nodes.reduce((total, { minor }) => total + minor, 0n);

const byMinorDescending = (a: { readonly minor: bigint }, b: { readonly minor: bigint }) =>
  a.minor > b.minor ? -1 : a.minor < b.minor ? 1 : 0;

function node(
  side: FlowNode['side'],
  key: string,
  label: string,
  kind: FlowNode['kind'],
  minor: bigint,
  hue: number | null = null,
): FlowNode {
  return { key: `${side}:${key}`, label, kind, hue, minor, side };
}

export function shapeFlow(shape: SpendingShape, income: readonly UncategorizedIncome[], options: FlowOptions): Flow {
  const inflow = (pending: boolean) =>
    income
      .filter((item) => item.currency === shape.currency && item.pending === pending)
      .reduce((total, { incomeMinor }) => total + BigInt(incomeMinor), 0n);
  const uncategorized = inflow(false);
  const pending = options.includePending ? inflow(true) : 0n;

  // `shape.income` holds categories with a negative net outflow: their income is its absolute value.
  const categories = shape.income
    .map((slice) => node('left', slice.key, slice.label, 'category', -slice.minor, slice.hue))
    .filter(({ minor }) => minor > 0n)
    .sort(byMinorDescending);
  const incomeMinor = sum(categories) + uncategorized + pending;
  const small = ({ minor }: FlowNode) => options.groupSmallShares && minor * 100n < incomeMinor * smallSharePercent;
  const grouped = sum(categories.filter(small));

  const spendingMinor = shape.totalMinor;
  const savedMinor = incomeMinor > spendingMinor ? incomeMinor - spendingMinor : 0n;
  const shortfallMinor = spendingMinor > incomeMinor ? spendingMinor - incomeMinor : 0n;

  const left = [
    ...categories.filter((category) => !small(category)),
    node('left', 'other', 'Other', 'other', grouped),
    node('left', 'uncategorized', 'Uncategorized', 'uncategorized', uncategorized),
    node('left', 'pending', 'Pending', 'pending', pending),
    node('left', 'fromSavings', 'From savings', 'fromSavings', shortfallMinor),
  ].filter(({ minor }) => minor > 0n);
  const right = [
    ...shape.slices.map((slice) => node('right', slice.key, slice.label, slice.kind, slice.minor, slice.hue)),
    node('right', 'saved', 'Saved', 'saved', savedMinor),
  ].filter(({ minor }) => minor > 0n);
  // The larger of income and spending (`Math.max` takes no `bigint`).
  const middleMinor = spendingMinor + savedMinor;

  return {
    left,
    middle: node('middle', 'total', 'Total', 'total', middleMinor),
    right,
    incomeMinor,
    spendingMinor,
    savedMinor,
    shortfallMinor,
  };
}

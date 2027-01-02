import type { AccountTransfers, UncategorizedIncome } from './category-reads';
import type { SpendingAccounts } from './spending-accounts';
import { type SpendingShape, smallSharePercent } from './spending-shape';

// Turns one period's spending shape, its uncategorised inflow and its transfers
// into the Flow view's three columns, in the shape's currency: what came into
// the counted accounts on the left, one Total in the middle, where it went on
// the right. Amounts stay in `bigint` minor units.
//
// Left, top to bottom: income categories largest first (with `groupSmallShares`,
// those under 3 % of the income total join one Other node), Uncategorized
// income, the savings accounts that gave money, other accounts, and the balance
// that covered the rest. Right: `shape.slices` in Share's order, the savings
// accounts that took money, other accounts, and what was left over.
//
// Both sides sum to the same Total. With C and S as the transfers' net on the
// counted and on the savings accounts, a savings account stands with its own net,
// other accounts with C + S (what no savings account explains), and the balance
// with income - spending + C (what changed on the counted accounts). Left less
// right is then income - spending - S + (C + S) - (income - spending + C) = 0.

export interface FlowNode {
  /** Unique within the flow. */
  readonly key: string;
  readonly label: string;
  /** `transfer` is a savings account or the other accounts; `leftOver` and `balance` are the change of the counted accounts' balance. */
  readonly kind: 'category' | 'uncategorized' | 'other' | 'total' | 'transfer' | 'leftOver' | 'balance';
  /** The category's colour, `#rrggbb`; `null` for every other kind. */
  readonly colour: string | null;
  /** The amount in minor units, above 0 on every side node. */
  readonly minor: bigint;
  readonly side: 'left' | 'middle' | 'right';
}

export interface Flow {
  readonly left: readonly FlowNode[];
  /** Total: what each side sums to. */
  readonly middle: FlowNode;
  readonly right: readonly FlowNode[];
  /** The income categories, Other and Uncategorized on the left. */
  readonly incomeMinor: bigint;
  /** The shape's total. */
  readonly spendingMinor: bigint;
}

export interface FlowInput {
  readonly shape: SpendingShape;
  /** The uncategorised inflow of the counted accounts. */
  readonly income: readonly UncategorizedIncome[];
  /** The net of the Transfer bookings per owned account. */
  readonly transfers: readonly AccountTransfers[];
  readonly accounts: SpendingAccounts;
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
  colour: string | null = null,
): FlowNode {
  return { key: `${side}:${key}`, label, kind, colour, minor, side };
}

/** The left nodes that are income, largest category first, and what they add up to. */
function incomeNodes({ shape, income, groupSmallShares }: FlowInput): { readonly nodes: readonly FlowNode[]; readonly minor: bigint } {
  const uncategorized = income
    .filter(({ currency }) => currency === shape.currency)
    .reduce((total, { incomeMinor }) => total + BigInt(incomeMinor), 0n);
  // `shape.income` holds categories with a negative net outflow: their income is its absolute value.
  const categories = shape.income
    .map((slice) => node('left', slice.key, slice.label, 'category', -slice.minor, slice.colour))
    .sort(byMinorDescending);
  const minor = sum(categories) + uncategorized;
  const small = (category: FlowNode) => groupSmallShares && category.minor * 100n < minor * smallSharePercent;
  return {
    nodes: [
      ...categories.filter((category) => !small(category)),
      node('left', 'other', 'Other', 'other', sum(categories.filter(small))),
      node('left', 'uncategorized', 'Uncategorized', 'uncategorized', uncategorized),
    ],
    minor,
  };
}

/** The transfer nodes of both sides, savings accounts largest first before the other accounts, and the net on the counted accounts. */
function transferNodes({ shape, transfers, accounts }: FlowInput) {
  const nets = new Map(
    transfers.filter(({ currency }) => currency === shape.currency).map((item) => [item.accountId, BigInt(item.netMinor)]),
  );
  const counted = accounts.counted.reduce((total, { id }) => total + (nets.get(id) ?? 0n), 0n);
  const savings = accounts.savings.map(({ id, displayName }) => ({ id, name: displayName, minor: nets.get(id) ?? 0n }));
  const other = counted + sum(savings);
  return {
    counted,
    left: [
      ...savings.map(({ id, name, minor }) => node('left', id, `From ${name}`, 'transfer', -minor)).sort(byMinorDescending),
      node('left', 'otherAccounts', 'From other accounts', 'transfer', other),
    ],
    right: [
      ...savings.map(({ id, name, minor }) => node('right', id, `To ${name}`, 'transfer', minor)).sort(byMinorDescending),
      node('right', 'otherAccounts', 'To other accounts', 'transfer', -other),
    ],
  };
}

export function shapeFlow(input: FlowInput): Flow {
  const { shape, accounts } = input;
  const income = incomeNodes(input);
  const transfers = transferNodes(input);
  const balance = income.minor - shape.totalMinor + transfers.counted;
  const only = accounts.counted.length === 1 ? accounts.counted[0]?.displayName : undefined;

  const left = [
    ...income.nodes,
    ...transfers.left,
    node('left', 'balance', only === undefined ? 'From balance' : `From ${only} balance`, 'balance', -balance),
  ].filter(({ minor }) => minor > 0n);
  const right = [
    ...shape.slices.map((slice) => node('right', slice.key, slice.label, slice.kind, slice.minor, slice.colour)),
    ...transfers.right,
    node('right', 'leftOver', only === undefined ? 'Left over' : `Left on ${only}`, 'leftOver', balance),
  ].filter(({ minor }) => minor > 0n);

  return {
    left,
    middle: node('middle', 'total', 'Total', 'total', sum(left)),
    right,
    incomeMinor: income.minor,
    spendingMinor: shape.totalMinor,
  };
}

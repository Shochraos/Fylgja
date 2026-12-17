import type { BuiltInCategory } from './category-rules';

export interface SpendingRow {
  currency: string;
  categoryId: string | null;
  builtIn: BuiltInCategory | null;
  pending: boolean;
  netMinor: bigint;
  outgoingMinor: bigint;
  netCount: number;
  outgoingCount: number;
}

export interface SpendingTotal {
  currency: string;
  categoryId: string | null;
  pending: boolean;
  spentMinor: bigint;
  count: number;
}

export function spendingTotals(rows: readonly SpendingRow[]): readonly SpendingTotal[] {
  const totals = new Map<string, SpendingTotal>();
  for (const row of rows) {
    if (row.builtIn === 'transfer') continue;
    const key = JSON.stringify([row.currency, row.categoryId, row.pending]);
    const outgoingOnly = row.categoryId === null;
    const spent = outgoingOnly ? -row.outgoingMinor : -row.netMinor;
    const count = outgoingOnly ? row.outgoingCount : row.netCount;
    const total = totals.get(key);
    if (total) {
      total.spentMinor += spent;
      total.count += count;
    } else totals.set(key, { currency: row.currency, categoryId: row.categoryId, pending: row.pending, spentMinor: spent, count });
  }
  return [...totals.values()].filter((total) => total.spentMinor !== 0n).sort(compareTotals);
}

function compareTotals(left: SpendingTotal, right: SpendingTotal): number {
  return (
    compareText(left.currency, right.currency) ||
    Number(left.pending) - Number(right.pending) ||
    compareCategory(left.categoryId, right.categoryId)
  );
}

function compareCategory(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return compareText(left, right);
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

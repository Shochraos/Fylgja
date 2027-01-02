import type { BuiltInCategory } from './category-rules';

export interface SpendingRow {
  currency: string;
  categoryId: string | null;
  builtIn: BuiltInCategory | null;
  netMinor: bigint;
  outgoingMinor: bigint;
  netCount: number;
  outgoingCount: number;
  incomingCount: number;
}

export interface SpendingTotal {
  currency: string;
  categoryId: string | null;
  spentMinor: bigint;
  count: number;
}

export interface UncategorizedIncome {
  currency: string;
  incomeMinor: bigint;
  count: number;
}

/** What the bookings in the built-in Transfer category add up to on one account: above 0 when more came in than went out. */
export interface AccountTransfers {
  accountId: string;
  currency: string;
  netMinor: bigint;
}

export function spendingTotals(rows: readonly SpendingRow[]): readonly SpendingTotal[] {
  const totals = new Map<string, SpendingTotal>();
  for (const row of rows) {
    if (row.builtIn === 'transfer') continue;
    const key = JSON.stringify([row.currency, row.categoryId]);
    const outgoingOnly = row.categoryId === null;
    const spent = outgoingOnly ? -row.outgoingMinor : -row.netMinor;
    const count = outgoingOnly ? row.outgoingCount : row.netCount;
    const total = totals.get(key);
    if (total) {
      total.spentMinor += spent;
      total.count += count;
    } else totals.set(key, { currency: row.currency, categoryId: row.categoryId, spentMinor: spent, count });
  }
  return [...totals.values()].filter((total) => total.spentMinor !== 0n).sort(compareTotals);
}

export function uncategorizedIncome(rows: readonly SpendingRow[]): readonly UncategorizedIncome[] {
  const sums = new Map<string, UncategorizedIncome>();
  for (const row of rows) {
    if (row.categoryId !== null) continue;
    const incoming = row.netMinor - row.outgoingMinor;
    const sum = sums.get(row.currency);
    if (sum) {
      sum.incomeMinor += incoming;
      sum.count += row.incomingCount;
    } else sums.set(row.currency, { currency: row.currency, incomeMinor: incoming, count: row.incomingCount });
  }
  return [...sums.values()].filter((sum) => sum.incomeMinor !== 0n).sort((left, right) => compareText(left.currency, right.currency));
}

function compareTotals(left: SpendingTotal, right: SpendingTotal): number {
  return compareText(left.currency, right.currency) || compareCategory(left.categoryId, right.categoryId);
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

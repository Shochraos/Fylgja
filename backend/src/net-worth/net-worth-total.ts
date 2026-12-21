import type { AccountKind } from '../banking/account-kind';
import type { ManualAccountKind } from '../manual-accounts/manual-account-kind';
import type { Bucket, CurrencyTotal, ItemFigure, NetWorthChange, NetWorthOptions, NetWorthResult } from './figures';

const accountBuckets: Readonly<Record<AccountKind, Bucket>> = {
  checking: 'cash',
  savings: 'savings',
  creditCard: 'liabilities',
};

const manualBuckets: Readonly<Record<ManualAccountKind, Bucket>> = {
  checking: 'cash',
  cash: 'cash',
  savings: 'savings',
  securities: 'investments',
  creditCard: 'liabilities',
};

export function bucketOf(
  item: { kind: 'account'; accountKind: AccountKind | null } | { kind: 'depot' } | { kind: 'manual'; accountKind: ManualAccountKind },
): Bucket {
  if (item.kind === 'depot') return 'investments';
  if (item.kind === 'manual') return manualBuckets[item.accountKind];
  return item.accountKind === null ? 'other' : accountBuckets[item.accountKind];
}

export function isCounted(item: ItemFigure, options: NetWorthOptions): boolean {
  if (!item.owned) return false;
  if (item.bucket === 'investments' && !options.investments) return false;
  if (item.bucket === 'liabilities' && !options.liabilities) return false;
  return true;
}

function ascending(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function emptySplit(): Record<Bucket, bigint | null> {
  return { cash: null, savings: null, investments: null, liabilities: null, other: null };
}

function currencyTotal(currency: string, items: readonly ItemFigure[]): CurrencyTotal {
  const split = emptySplit();
  let totalMinor = 0n;
  let pendingMinor: bigint | null = null;
  for (const item of items) {
    const amount = item.amountMinor ?? 0n;
    split[item.bucket] = (split[item.bucket] ?? 0n) + amount;
    totalMinor += amount;
    if (item.pendingMinor !== null) pendingMinor = (pendingMinor ?? 0n) + item.pendingMinor;
  }
  return { currency, totalMinor, afterPendingMinor: pendingMinor === null ? null : totalMinor + pendingMinor, split };
}

export function netWorth(items: readonly ItemFigure[], options: NetWorthOptions): NetWorthResult {
  const counted = items.filter((item) => isCounted(item, options));
  const missing = counted.filter((item) => item.amountMinor === null).map((item) => item.id);
  const byCurrency = new Map<string, ItemFigure[]>();
  for (const item of counted) {
    if (item.amountMinor === null) continue;
    byCurrency.set(item.currency, [...(byCurrency.get(item.currency) ?? []), item]);
  }
  const totals = [...byCurrency.keys()].sort(ascending).map((currency) => currencyTotal(currency, byCurrency.get(currency) ?? []));
  return { totals, missing: missing.sort(ascending) };
}

function countedById(items: readonly ItemFigure[], options: NetWorthOptions): Map<string, ItemFigure> {
  return new Map(items.filter((item) => isCounted(item, options)).map((item) => [item.id, item]));
}

export function netWorthChange(current: readonly ItemFigure[], previous: readonly ItemFigure[], options: NetWorthOptions): NetWorthChange {
  const now = countedById(current, options);
  const before = countedById(previous, options);
  const ids = new Set([...now.keys(), ...before.keys()]);
  const sums = new Map<string, bigint>();
  const missing: string[] = [];
  for (const id of ids) {
    const end = now.get(id);
    const start = before.get(id);
    if (end?.amountMinor == null || start?.amountMinor == null || end.currency !== start.currency) {
      missing.push(id);
      continue;
    }
    sums.set(end.currency, (sums.get(end.currency) ?? 0n) + end.amountMinor - start.amountMinor);
  }
  const changes = [...sums.keys()].sort(ascending).map((currency) => ({ currency, amountMinor: sums.get(currency) ?? 0n }));
  return { changes, missing: missing.sort(ascending) };
}

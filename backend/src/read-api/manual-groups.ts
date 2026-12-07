import { reportedPaidIn } from '../manual-accounts/reported-paid-in';
import type { ManualEntryFigures, NetWorthOptions } from '../net-worth/figures';
import { isCounted, netWorth } from '../net-worth/net-worth-total';
import type { ManualFigures } from '../storage/postgres-manual-reads';
import { amountAt, currentSince, difference, figureNow, type ManualItem } from './net-worth-items';
import type { ManualBank, Subtotal } from './overview-shapes';

export interface ManualOverviewEntry {
  readonly kind: 'manual';
  readonly manual: ManualFigures;
  readonly counted: boolean;
  readonly balance: ManualEntryFigures | null;
  readonly paidIn: bigint | null;
  readonly gain: bigint | null;
  readonly monthChange: bigint | null;
}

export interface ManualGroup {
  readonly bank: ManualBank | null;
  readonly lastEntryDay: string | null;
  readonly subtotals: readonly Subtotal[];
  readonly entries: readonly ManualOverviewEntry[];
}

export function manualEntryOf(item: ManualItem, monthEnd: string, options: NetWorthOptions): ManualOverviewEntry {
  const balance = item.manual.latest;
  const paidIn = reportedPaidIn(item.manual.accountKind, balance?.paidInMinor ?? null);
  return {
    kind: 'manual',
    manual: item.manual,
    counted: isCounted(figureNow(item), options),
    balance,
    paidIn,
    gain: difference(balance?.amountMinor ?? null, paidIn),
    monthChange: difference(currentSince(item, monthEnd), amountAt(item, monthEnd)),
  };
}

function lastEntryDay(items: readonly ManualItem[]): string | null {
  return items.reduce<string | null>((last, { manual }) => {
    const day = manual.latest?.day ?? null;
    return day !== null && (last === null || day > last) ? day : last;
  }, null);
}

function group(bank: ManualBank | null, items: readonly ManualItem[], monthEnd: string, options: NetWorthOptions): ManualGroup {
  const totals = netWorth(items.map(figureNow), options).totals;
  return {
    bank,
    lastEntryDay: lastEntryDay(items),
    subtotals: totals.map(({ currency, totalMinor }) => ({ currency, amountMinor: totalMinor })),
    entries: items.map((item) => manualEntryOf(item, monthEnd, options)),
  };
}

export function manualGroups(
  items: readonly ManualItem[],
  banks: readonly ManualBank[],
  monthEnd: string,
  options: NetWorthOptions,
): ManualGroup[] {
  const listed = new Set(banks.map((bank) => bank.id.toLowerCase()));
  const keyOf = (item: ManualItem) => {
    const key = item.manual.bankId?.toLowerCase() ?? null;
    return key !== null && listed.has(key) ? key : null;
  };
  const unlisted = items.filter((item) => keyOf(item) === null);
  return [
    ...banks.map((bank) =>
      group(
        bank,
        items.filter((item) => keyOf(item) === bank.id.toLowerCase()),
        monthEnd,
        options,
      ),
    ),
    ...(unlisted.length === 0 ? [] : [group(null, unlisted, monthEnd, options)]),
  ];
}

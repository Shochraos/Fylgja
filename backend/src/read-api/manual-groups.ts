import type { ManualEntryFigures, NetWorthOptions } from '../net-worth/figures';
import { isCounted, netWorth } from '../net-worth/net-worth-total';
import type { ManualFigures } from '../storage/postgres-manual-reads';
import { amountAt, currentSince, difference, figureNow, type ManualItem } from './net-worth-items';
import type { Subtotal } from './overview-groups';

export interface ManualOverviewEntry {
  readonly kind: 'manual';
  readonly manual: ManualFigures;
  readonly counted: boolean;
  readonly balance: ManualEntryFigures | null;
  readonly paidIn: bigint | null;
  readonly gain: bigint | null;
  readonly monthChange: bigint | null;
}

export interface ManualBank {
  readonly id: string;
  readonly name: string;
}

export interface ManualGroup {
  readonly bank: ManualBank | null;
  readonly lastEntryDay: string | null;
  readonly subtotals: readonly Subtotal[];
  readonly entries: readonly ManualOverviewEntry[];
}

function entryOf(item: ManualItem, monthEnd: string, options: NetWorthOptions): ManualOverviewEntry {
  const balance = item.manual.latest;
  const paidIn = item.manual.accountKind === 'securities' ? (balance?.paidInMinor ?? null) : null;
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
    entries: items.map((item) => entryOf(item, monthEnd, options)),
  };
}

function bankKey(bankId: string | null): string | null {
  return bankId === null ? null : bankId.toLowerCase();
}

export function manualGroups(
  items: readonly ManualItem[],
  banks: readonly ManualBank[],
  monthEnd: string,
  options: NetWorthOptions,
): ManualGroup[] {
  const under = (bankId: string | null) => items.filter((item) => bankKey(item.manual.bankId) === bankKey(bankId));
  const unbanked = under(null);
  return [
    ...banks.map((bank) => group(bank, under(bank.id), monthEnd, options)),
    ...(unbanked.length === 0 ? [] : [group(null, unbanked, monthEnd, options)]),
  ];
}

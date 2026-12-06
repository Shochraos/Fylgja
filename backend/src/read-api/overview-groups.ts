import { depotValueCurrency } from '../banking/depot-store';
import { paidIn, statementValue } from '../net-worth/depot-figures';
import type { NetWorthChange, NetWorthOptions, NetWorthResult } from '../net-worth/figures';
import { isCounted, netWorth, netWorthChange } from '../net-worth/net-worth-total';
import type { AccountFigures, DepotFigures } from '../storage/postgres-net-worth-reads';
import type { BankLoginJson } from './bank-login-reads';
import { amountAt, currentSince, difference, figureAt, figureNow, figureSince, type NetWorthItem } from './net-worth-items';

export interface AccountEntry {
  readonly kind: 'account';
  readonly account: AccountFigures;
  readonly counted: boolean;
  readonly monthChange: bigint | null;
}

export interface DepotEntry {
  readonly kind: 'depot';
  readonly depot: DepotFigures;
  readonly counted: boolean;
  readonly value: { readonly amountMinor: bigint; readonly statementDate: string } | null;
  readonly paidIn: bigint | null;
  readonly gain: bigint | null;
  readonly monthChange: bigint | null;
}

export type OverviewEntry = AccountEntry | DepotEntry;

export interface Subtotal {
  readonly currency: string;
  readonly amountMinor: bigint;
}

export interface BankGroup {
  readonly loginId: string;
  readonly login: BankLoginJson | null;
  readonly lastCompleteSync: Date | null;
  readonly subtotals: readonly Subtotal[];
  readonly entries: readonly OverviewEntry[];
}

export interface SharedGroup {
  readonly bankCode: string;
  readonly entries: readonly OverviewEntry[];
}

export interface Overview {
  readonly banks: readonly BankGroup[];
  readonly shared: readonly SharedGroup[];
  readonly netWorth: NetWorthResult;
  readonly change: NetWorthChange;
}

interface Valued {
  readonly item: NetWorthItem;
  readonly entry: OverviewEntry;
}

function depotValue(depot: DepotFigures): DepotEntry['value'] {
  const amountMinor = depot.latest === null ? null : statementValue(depot.latest, depotValueCurrency);
  return depot.latest === null || amountMinor === null ? null : { amountMinor, statementDate: depot.latest.statementDate };
}

function entryOf(item: NetWorthItem, monthEnd: string, options: NetWorthOptions): OverviewEntry {
  const counted = isCounted(figureNow(item), options);
  const monthChange = difference(currentSince(item, monthEnd), amountAt(item, monthEnd));
  if (item.kind === 'account') return { kind: 'account', account: item.account, counted, monthChange };
  const value = depotValue(item.depot);
  const paid = item.depot.latest === null ? null : paidIn(item.depot.latest, depotValueCurrency);
  return {
    kind: 'depot',
    depot: item.depot,
    counted,
    value,
    paidIn: paid,
    gain: difference(value?.amountMinor ?? null, paid),
    monthChange,
  };
}

function factsOf(item: NetWorthItem): AccountFigures | DepotFigures {
  return item.kind === 'account' ? item.account : item.depot;
}

function earliestSync(valued: readonly Valued[]): Date | null {
  let earliest: Date | null = null;
  for (const { item } of valued) {
    const sync = factsOf(item).lastCompleteSync;
    if (sync === null) return null;
    if (earliest === null || sync < earliest) earliest = sync;
  }
  return earliest;
}

function bankGroup(loginId: string, login: BankLoginJson | null, valued: readonly Valued[], options: NetWorthOptions): BankGroup {
  const totals = netWorth(
    valued.map(({ item }) => figureNow(item)),
    options,
  ).totals;
  return {
    loginId,
    login,
    lastCompleteSync: earliestSync(valued),
    subtotals: totals.map(({ currency, totalMinor }) => ({ currency, amountMinor: totalMinor })),
    entries: valued.map(({ entry }) => entry),
  };
}

function sharedGroups(valued: readonly Valued[]): SharedGroup[] {
  const groups = new Map<string, OverviewEntry[]>();
  for (const { item, entry } of valued) {
    const bankCode = factsOf(item).bankCode;
    groups.set(bankCode, [...(groups.get(bankCode) ?? []), entry]);
  }
  return [...groups].map(([bankCode, entries]) => ({ bankCode, entries }));
}

function bankGroups(owned: readonly Valued[], logins: readonly BankLoginJson[], options: NetWorthOptions): BankGroup[] {
  const loginIds = [...new Set([...logins.map((login) => login.id), ...owned.map(({ item }) => factsOf(item).loginId)])];
  return loginIds.map((loginId) =>
    bankGroup(
      loginId,
      logins.find((login) => login.id === loginId) ?? null,
      owned.filter(({ item }) => factsOf(item).loginId === loginId),
      options,
    ),
  );
}

export function overviewOf(
  items: readonly NetWorthItem[],
  logins: readonly BankLoginJson[],
  monthEnd: string,
  options: NetWorthOptions,
): Overview {
  const valued = items.map((item) => ({ item, entry: entryOf(item, monthEnd, options) }));
  const isOwned = (candidate: Valued) => factsOf(candidate.item).role === 'owner';
  return {
    banks: bankGroups(valued.filter(isOwned), logins, options),
    shared: sharedGroups(valued.filter((candidate) => !isOwned(candidate))),
    netWorth: netWorth(items.map(figureNow), options),
    change: netWorthChange(
      items.map((item) => figureSince(item, monthEnd)),
      items.map((item) => figureAt(item, monthEnd)),
      options,
    ),
  };
}

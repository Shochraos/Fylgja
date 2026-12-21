import type { AccessRole } from '../access/item-access';
import { depotValueCurrency } from '../banking/depot-store';
import { paidIn } from '../net-worth/depot-figures';
import type { NetWorthChange, NetWorthOptions, NetWorthResult } from '../net-worth/figures';
import { isCounted, netWorth, netWorthChange } from '../net-worth/net-worth-total';
import type { AccountFigures, DepotFigures } from '../storage/postgres-net-worth-reads';
import type { SharePerson } from '../storage/postgres-user-lookup';
import type { BankLoginJson } from './bank-login-reads';
import { type ManualGroup, type ManualOverviewEntry, manualEntryOf, manualGroups } from './manual-groups';
import {
  type AccountItem,
  afterPendingOf,
  amountAt,
  currentAmount,
  currentSince,
  type DepotItem,
  difference,
  figureAt,
  figureNow,
  figureSince,
  type ManualItem,
  type NetWorthItem,
} from './net-worth-items';
import type { ManualBank, Subtotal } from './overview-shapes';

export interface AccountEntry {
  readonly kind: 'account';
  readonly account: AccountFigures;
  readonly counted: boolean;
  readonly afterPending: bigint | null;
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

export type BankEntry = AccountEntry | DepotEntry;

export type OverviewEntry = BankEntry | ManualOverviewEntry;

interface GroupFigures {
  readonly lastCompleteSync: Date | null;
  readonly subtotals: readonly Subtotal[];
  readonly entries: readonly BankEntry[];
}

export interface LoginBankGroup extends GroupFigures {
  readonly loginId: string;
  readonly login: BankLoginJson | null;
}

export interface CodeBankGroup extends GroupFigures {
  readonly loginId: null;
  readonly bankCode: string;
  readonly login: null;
}

export type BankGroup = LoginBankGroup | CodeBankGroup;

export interface SharedGroup {
  readonly sharedBy: SharePerson | null;
  readonly entries: readonly OverviewEntry[];
}

export interface Overview {
  readonly banks: readonly BankGroup[];
  readonly shared: readonly SharedGroup[];
  readonly manual: readonly ManualGroup[];
  readonly netWorth: NetWorthResult;
  readonly change: NetWorthChange;
}

type BankItem = AccountItem | DepotItem;

interface Valued {
  readonly item: BankItem;
  readonly entry: BankEntry;
}

function depotValue(item: DepotItem): DepotEntry['value'] {
  const amountMinor = currentAmount(item);
  const { latest } = item.depot;
  return latest === null || amountMinor === null ? null : { amountMinor, statementDate: latest.statementDate };
}

function entryOf(item: BankItem, monthEnd: string, options: NetWorthOptions): BankEntry {
  const counted = isCounted(figureNow(item), options);
  const monthChange = difference(currentSince(item, monthEnd), amountAt(item, monthEnd));
  if (item.kind === 'account')
    return { kind: 'account', account: item.account, counted, afterPending: afterPendingOf(item.account), monthChange };
  const value = depotValue(item);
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

function factsOf(item: BankItem): AccountFigures | DepotFigures {
  return item.kind === 'account' ? item.account : item.depot;
}

function itemFacts(item: NetWorthItem): { readonly role: AccessRole; readonly sharedBy: SharePerson | null } {
  return item.kind === 'manual' ? item.manual : factsOf(item);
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

function groupFigures(valued: readonly Valued[], options: NetWorthOptions): GroupFigures {
  const totals = netWorth(
    valued.map(({ item }) => figureNow(item)),
    options,
  ).totals;
  return {
    lastCompleteSync: earliestSync(valued),
    subtotals: totals.map(({ currency, totalMinor }) => ({ currency, amountMinor: totalMinor })),
    entries: valued.map(({ entry }) => entry),
  };
}

function loginGroups(owned: readonly Valued[], logins: readonly BankLoginJson[], options: NetWorthOptions): LoginBankGroup[] {
  const ownedLogins = owned.flatMap(({ item }) => factsOf(item).loginId ?? []);
  const loginIds = [...new Set([...logins.map((login) => login.id), ...ownedLogins])];
  return loginIds.map((loginId) => ({
    loginId,
    login: logins.find((login) => login.id === loginId) ?? null,
    ...groupFigures(
      owned.filter(({ item }) => factsOf(item).loginId === loginId),
      options,
    ),
  }));
}

function codeGroups(owned: readonly Valued[], options: NetWorthOptions): CodeBankGroup[] {
  const unheld = owned.filter(({ item }) => factsOf(item).loginId === null);
  const bankCodes = [...new Set(unheld.map(({ item }) => factsOf(item).bankCode))].sort();
  return bankCodes.map((bankCode) => ({
    loginId: null,
    bankCode,
    login: null,
    ...groupFigures(
      unheld.filter(({ item }) => factsOf(item).bankCode === bankCode),
      options,
    ),
  }));
}

function bankGroups(owned: readonly Valued[], logins: readonly BankLoginJson[], options: NetWorthOptions): BankGroup[] {
  return [...loginGroups(owned, logins, options), ...codeGroups(owned, options)];
}

function isBankItem(item: NetWorthItem): item is BankItem {
  return item.kind !== 'manual';
}

function isManualItem(item: NetWorthItem): item is ManualItem {
  return item.kind === 'manual';
}

function overviewEntry(item: NetWorthItem, monthEnd: string, options: NetWorthOptions): OverviewEntry {
  return item.kind === 'manual' ? manualEntryOf(item, monthEnd, options) : entryOf(item, monthEnd, options);
}

function sharerKey(sharedBy: SharePerson | null): string | null {
  return sharedBy?.username ?? null;
}

function bySharer(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? -1 : 1;
}

function sharedGroups(viewed: readonly NetWorthItem[], monthEnd: string, options: NetWorthOptions): SharedGroup[] {
  const groups = new Map<string | null, { sharedBy: SharePerson | null; entries: OverviewEntry[] }>();
  for (const item of viewed) {
    const { sharedBy } = itemFacts(item);
    const key = sharerKey(sharedBy);
    const group = groups.get(key) ?? { sharedBy, entries: [] };
    group.entries.push(overviewEntry(item, monthEnd, options));
    groups.set(key, group);
  }
  return [...groups].sort(([left], [right]) => bySharer(left, right)).map(([, group]) => group);
}

export function overviewOf(
  items: readonly NetWorthItem[],
  logins: readonly BankLoginJson[],
  manualBanks: readonly ManualBank[],
  monthEnd: string,
  options: NetWorthOptions,
): Overview {
  const owned = items.filter((item) => itemFacts(item).role === 'owner');
  const valued = owned.filter(isBankItem).map((item) => ({ item, entry: entryOf(item, monthEnd, options) }));
  return {
    banks: bankGroups(valued, logins, options),
    shared: sharedGroups(
      items.filter((item) => itemFacts(item).role !== 'owner'),
      monthEnd,
      options,
    ),
    manual: manualGroups(owned.filter(isManualItem), manualBanks, monthEnd, options),
    netWorth: netWorth(items.map(figureNow), options),
    change: netWorthChange(
      items.map((item) => figureSince(item, monthEnd)),
      items.map((item) => figureAt(item, monthEnd)),
      options,
    ),
  };
}

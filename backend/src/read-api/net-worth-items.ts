import { depotValueCurrency } from '../banking/depot-store';
import { accountDay } from '../banking/fints/checks';
import { balanceAt } from '../net-worth/account-day-balance';
import { statementAt, statementValue } from '../net-worth/depot-figures';
import type { Bucket, ItemFigure } from '../net-worth/figures';
import { entryAt } from '../net-worth/manual-balance';
import { bucketOf } from '../net-worth/net-worth-total';
import type { ManualFigures } from '../storage/postgres-manual-reads';
import type { AccountFigures, DepotFigures } from '../storage/postgres-net-worth-reads';

export interface AccountItem {
  readonly kind: 'account';
  readonly account: AccountFigures;
}

export interface DepotItem {
  readonly kind: 'depot';
  readonly depot: DepotFigures;
}

export interface ManualItem {
  readonly kind: 'manual';
  readonly manual: ManualFigures;
}

export type NetWorthItem = AccountItem | DepotItem | ManualItem;

export function netWorthItems(
  accounts: readonly AccountFigures[],
  depots: readonly DepotFigures[],
  manual: readonly ManualFigures[],
): NetWorthItem[] {
  return [
    ...accounts.map((account) => ({ kind: 'account' as const, account })),
    ...depots.map((depot) => ({ kind: 'depot' as const, depot })),
    ...manual.map((figures) => ({ kind: 'manual' as const, manual: figures })),
  ];
}

export function currentAmount(item: NetWorthItem): bigint | null {
  if (item.kind === 'account') return item.account.current?.amountMinor ?? null;
  if (item.kind === 'manual') return item.manual.latest?.amountMinor ?? null;
  return item.depot.latest === null ? null : statementValue(item.depot.latest, depotValueCurrency);
}

export function currentSince(item: NetWorthItem, day: string): bigint | null {
  if (item.kind === 'depot' && (item.depot.latest === null || accountDay(item.depot.latest.observedAt) <= day)) return null;
  return currentAmount(item);
}

export function amountAt(item: NetWorthItem, day: string): bigint | null {
  if (item.kind === 'account') return balanceAt(item.account.history, day);
  if (item.kind === 'manual') return entryAt(item.manual.entries, day)?.amountMinor ?? null;
  const statement = statementAt(item.depot.statements, day);
  return statement === null ? null : statementValue(statement, depotValueCurrency);
}

export function difference(end: bigint | null, start: bigint | null): bigint | null {
  return end === null || start === null ? null : end - start;
}

function placement(item: NetWorthItem): { readonly bucket: Bucket; readonly currency: string } {
  if (item.kind === 'account')
    return { bucket: bucketOf({ kind: 'account', accountKind: item.account.accountKind }), currency: item.account.currency };
  if (item.kind === 'manual')
    return { bucket: bucketOf({ kind: 'manual', accountKind: item.manual.accountKind }), currency: item.manual.currency };
  return { bucket: bucketOf({ kind: 'depot' }), currency: depotValueCurrency };
}

function itemFacts(item: NetWorthItem): AccountFigures | DepotFigures | ManualFigures {
  if (item.kind === 'account') return item.account;
  return item.kind === 'depot' ? item.depot : item.manual;
}

/** The account's current balance once its pending entries are booked; null without a balance or pending entries. */
export function afterPendingOf(account: AccountFigures): bigint | null {
  return account.current === null || account.pendingMinor === null ? null : account.current.amountMinor + account.pendingMinor;
}

function figure(item: NetWorthItem, amountMinor: bigint | null, pendingMinor: bigint | null): ItemFigure {
  const facts = itemFacts(item);
  return { id: facts.id, owned: facts.role === 'owner', ...placement(item), amountMinor, pendingMinor };
}

export function figureNow(item: NetWorthItem): ItemFigure {
  return figure(item, currentAmount(item), item.kind === 'account' ? item.account.pendingMinor : null);
}

export function figureAt(item: NetWorthItem, day: string): ItemFigure {
  return figure(item, amountAt(item, day), null);
}

export function figureSince(item: NetWorthItem, day: string): ItemFigure {
  return figure(item, currentSince(item, day), null);
}

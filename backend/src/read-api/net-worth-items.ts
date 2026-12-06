import { depotValueCurrency } from '../banking/depot-store';
import { accountDay } from '../banking/fints/checks';
import { balanceAt } from '../net-worth/account-day-balance';
import { statementAt, statementValue } from '../net-worth/depot-figures';
import type { ItemFigure } from '../net-worth/figures';
import { bucketOf } from '../net-worth/net-worth-total';
import type { AccountFigures, DepotFigures } from '../storage/postgres-net-worth-reads';

export interface AccountItem {
  readonly kind: 'account';
  readonly account: AccountFigures;
}

export interface DepotItem {
  readonly kind: 'depot';
  readonly depot: DepotFigures;
}

export type NetWorthItem = AccountItem | DepotItem;

export function netWorthItems(accounts: readonly AccountFigures[], depots: readonly DepotFigures[]): NetWorthItem[] {
  return [
    ...accounts.map((account) => ({ kind: 'account' as const, account })),
    ...depots.map((depot) => ({ kind: 'depot' as const, depot })),
  ];
}

export function currentAmount(item: NetWorthItem): bigint | null {
  if (item.kind === 'account') return item.account.current?.amountMinor ?? null;
  return item.depot.latest === null ? null : statementValue(item.depot.latest, depotValueCurrency);
}

export function currentSince(item: NetWorthItem, day: string): bigint | null {
  if (item.kind === 'depot' && (item.depot.latest === null || accountDay(item.depot.latest.observedAt) <= day)) return null;
  return currentAmount(item);
}

export function amountAt(item: NetWorthItem, day: string): bigint | null {
  if (item.kind === 'account') return balanceAt(item.account.history, day);
  const statement = statementAt(item.depot.statements, day);
  return statement === null ? null : statementValue(statement, depotValueCurrency);
}

export function difference(end: bigint | null, start: bigint | null): bigint | null {
  return end === null || start === null ? null : end - start;
}

function figure(item: NetWorthItem, amountMinor: bigint | null): ItemFigure {
  const facts = item.kind === 'account' ? item.account : item.depot;
  return {
    id: facts.id,
    bucket: bucketOf(item.kind === 'account' ? { kind: 'account', accountKind: item.account.accountKind } : { kind: 'depot' }),
    owned: facts.role === 'owner',
    currency: item.kind === 'account' ? item.account.currency : depotValueCurrency,
    amountMinor,
  };
}

export function figureNow(item: NetWorthItem): ItemFigure {
  return figure(item, currentAmount(item));
}

export function figureAt(item: NetWorthItem, day: string): ItemFigure {
  return figure(item, amountAt(item, day));
}

export function figureSince(item: NetWorthItem, day: string): ItemFigure {
  return figure(item, currentSince(item, day));
}

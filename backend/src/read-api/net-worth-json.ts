import { depotValueCurrency } from '../banking/depot-store';
import type { Bucket, CurrencyTotal } from '../net-worth/figures';
import type { CashBalance, CashDay } from './cash-balance';
import type { ManualGroup, ManualOverviewEntry } from './manual-groups';
import type { HistoryPoint, NetWorthHistory } from './net-worth-reads';
import type { AccountEntry, BankEntry, BankGroup, DepotEntry, Overview, OverviewEntry, SharedGroup } from './overview-groups';
import { type AmountJson, amountJson, timestamp } from './read-json';

function optionalAmount(minor: bigint | null, currency: string): AmountJson | null {
  return minor === null ? null : amountJson(minor, currency);
}

function accountEntryJson({ account, counted, afterPending, monthChange }: AccountEntry) {
  return {
    kind: 'account' as const,
    id: account.id,
    accountKind: account.accountKind,
    displayName: account.displayName,
    iban: account.iban,
    currency: account.currency,
    role: account.role,
    sharedBy: account.sharedBy,
    counted,
    balance:
      account.current === null
        ? null
        : { ...amountJson(account.current.amountMinor, account.currency), observedAt: account.current.observedAt.toISOString() },
    afterPending: optionalAmount(afterPending, account.currency),
    monthChange: optionalAmount(monthChange, account.currency),
    through: account.through,
    coveredFrom: account.coveredFrom,
    synced: account.synced,
    lastCompleteSync: timestamp(account.lastCompleteSync),
  };
}

function depotEntryJson({ depot, counted, value, paidIn, gain, monthChange }: DepotEntry) {
  return {
    kind: 'depot' as const,
    id: depot.id,
    displayName: depot.displayName,
    depotNumber: depot.depotNumber,
    role: depot.role,
    sharedBy: depot.sharedBy,
    counted,
    value: value === null ? null : { ...amountJson(value.amountMinor, depotValueCurrency), statementDate: value.statementDate },
    paidIn: optionalAmount(paidIn, depotValueCurrency),
    gain: optionalAmount(gain, depotValueCurrency),
    monthChange: optionalAmount(monthChange, depotValueCurrency),
    lastCompleteSync: timestamp(depot.lastCompleteSync),
  };
}

function bankEntryJson(entry: BankEntry) {
  return entry.kind === 'account' ? accountEntryJson(entry) : depotEntryJson(entry);
}

function bankJson(group: BankGroup) {
  const figures = {
    lastCompleteSync: timestamp(group.lastCompleteSync),
    subtotals: group.subtotals.map(({ currency, amountMinor }) => amountJson(amountMinor, currency)),
    items: group.entries.map(bankEntryJson),
  };
  if (group.loginId === null) return { id: null, login: null, bankCode: group.bankCode, ...figures };
  if (group.login === null) return { id: group.loginId, login: null, ...figures };
  const { accounts: _accounts, depots: _depots, ...state } = group.login;
  return { ...state, ...figures };
}

function manualEntryJson({ manual, counted, balance, paidIn, gain, monthChange }: ManualOverviewEntry) {
  return {
    kind: 'manual' as const,
    id: manual.id,
    displayName: manual.displayName,
    accountKind: manual.accountKind,
    currency: manual.currency,
    role: manual.role,
    sharedBy: manual.sharedBy,
    counted,
    balance: balance === null ? null : { ...amountJson(balance.amountMinor, manual.currency), day: balance.day },
    paidIn: optionalAmount(paidIn, manual.currency),
    gain: optionalAmount(gain, manual.currency),
    monthChange: optionalAmount(monthChange, manual.currency),
  };
}

function entryJson(entry: OverviewEntry) {
  return entry.kind === 'manual' ? manualEntryJson(entry) : bankEntryJson(entry);
}

function sharedJson({ sharedBy, entries }: SharedGroup) {
  return { sharedBy, items: entries.map(entryJson) };
}

function manualJson({ bank, lastEntryDay, subtotals, entries }: ManualGroup) {
  return {
    bank: bank === null ? null : { id: bank.id, name: bank.name },
    lastEntryDay,
    subtotals: subtotals.map(({ currency, amountMinor }) => amountJson(amountMinor, currency)),
    items: entries.map(manualEntryJson),
  };
}

function splitJson(split: CurrencyTotal['split'], currency: string): Record<Bucket, AmountJson | null> {
  return {
    cash: optionalAmount(split.cash, currency),
    savings: optionalAmount(split.savings, currency),
    investments: optionalAmount(split.investments, currency),
    liabilities: optionalAmount(split.liabilities, currency),
    other: optionalAmount(split.other, currency),
  };
}

export function overviewJson({ banks, shared, manual, netWorth, change }: Overview) {
  const changes = new Map(change.changes.map(({ currency, amountMinor }) => [currency, amountMinor]));
  return {
    banks: banks.map(bankJson),
    shared: shared.map(sharedJson),
    manual: manual.map(manualJson),
    netWorth: {
      totals: netWorth.totals.map(({ currency, totalMinor, afterPendingMinor, split }) => ({
        currency,
        total: amountJson(totalMinor, currency),
        afterPending: optionalAmount(afterPendingMinor, currency),
        changeSinceMonthEnd: optionalAmount(changes.get(currency) ?? null, currency),
        split: splitJson(split, currency),
      })),
      missing: [...netWorth.missing],
      changeMissing: [...change.missing],
    },
  };
}

function pointJson({ day, totals, missing }: HistoryPoint) {
  return {
    day,
    totals: totals.map(({ currency, amountMinor }) => ({ currency, amountMinor: amountMinor.toString() })),
    missing: [...missing],
  };
}

export function historyJson({ points }: NetWorthHistory) {
  return { points: points.map(pointJson) };
}

function cashDayJson({ day, amountMinor }: CashDay) {
  return { day, amountMinor: amountMinor === null ? null : amountMinor.toString() };
}

export function cashBalanceJson({ month, currency, days, previousDays, current }: CashBalance) {
  return {
    month,
    currency,
    days: days.map(cashDayJson),
    previousDays: previousDays.map(cashDayJson),
    current:
      current === null
        ? null
        : {
            amountMinor: current.amountMinor.toString(),
            observedAt: current.observedAt.toISOString(),
            afterPendingMinor: current.afterPendingMinor === null ? null : current.afterPendingMinor.toString(),
          },
  };
}

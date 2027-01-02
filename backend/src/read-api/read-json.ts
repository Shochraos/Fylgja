import type { AccountSummary, BalanceRecord, BookingRecord, PendingRecord, RunRecord } from '../storage/postgres-account-reads';
import type { DepotSummary, HoldingRecord, StatementRecord, StatementWithHoldings } from '../storage/postgres-depot-reads';
import type { TransactionEntry } from '../storage/postgres-transaction-reads';

export interface AmountJson {
  readonly amountMinor: string;
  readonly currency: string;
}

export function amountJson(minor: bigint, currency: string): AmountJson {
  return { amountMinor: minor.toString(), currency };
}

function optionalAmount(minor: bigint | null, currency: string | null): AmountJson | null {
  return minor === null || currency === null ? null : amountJson(minor, currency);
}

export function timestamp(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function balanceJson({ amountMinor, currency, observedAt }: BalanceRecord) {
  return { ...amountJson(amountMinor, currency), observedAt: observedAt.toISOString() };
}

export function accountJson(account: AccountSummary) {
  const { lastRun } = account;
  return {
    kind: 'account' as const,
    id: account.id,
    role: account.role,
    bankCode: account.bankCode,
    iban: account.iban,
    currency: account.currency,
    displayName: account.displayName,
    accountKind: account.accountKind,
    loginId: account.loginId,
    synced: account.synced,
    sharedBy: account.sharedBy,
    balance: account.balance === null ? null : balanceJson(account.balance),
    through: account.through,
    lastRun:
      lastRun === null
        ? null
        : {
            startedAt: lastRun.startedAt.toISOString(),
            finishedAt: timestamp(lastRun.finishedAt),
            result: lastRun.result,
            reason: lastRun.reason,
          },
  };
}

export function bookingJson(booking: BookingRecord) {
  const { id, bookingDate, valueDate, amountMinor, currency, description, bankReference, categoryId } = booking;
  return { id, bookingDate, valueDate, ...amountJson(amountMinor, currency), description, bankReference, categoryId };
}

export function pendingJson(entry: PendingRecord) {
  const { position, bookingDate, valueDate, amountMinor, currency, description, bankReference } = entry;
  return { position, bookingDate, valueDate, ...amountJson(amountMinor, currency), description, bankReference };
}

export function recentEntryJson(entry: TransactionEntry) {
  const account = { id: entry.accountId, displayName: entry.accountName };
  const amount = amountJson(entry.amountMinor, entry.currency);
  if (entry.kind === 'pending') {
    const { position, bookingDate, valueDate, description, bankReference } = entry;
    // The store keeps no counterparty of a pending entry.
    return { kind: entry.kind, account, position, bookingDate, valueDate, ...amount, description, counterparty: null, bankReference };
  }
  const { id, bookingDate, valueDate, description, counterparty, bankReference, categoryId, categorySource, suggestedCategoryId, goal } =
    entry;
  const texts = { description, counterparty, bankReference };
  const category = { categoryId, categorySource, suggestedCategoryId };
  return { kind: entry.kind, account, id, bookingDate, valueDate, ...amount, ...texts, ...category, goal };
}

export function runJson(run: RunRecord) {
  return {
    kind: run.kind,
    startedAt: run.startedAt.toISOString(),
    finishedAt: timestamp(run.finishedAt),
    windowFrom: run.windowFrom,
    windowTo: run.windowTo,
    result: run.result,
    reason: run.reason,
    added: run.added,
  };
}

export function statementJson(statement: StatementRecord) {
  return {
    id: String(statement.id),
    statementDate: statement.statementDate,
    observedAt: statement.observedAt.toISOString(),
    total: optionalAmount(statement.totalMinor, statement.totalCurrency),
    holdingCount: statement.holdingCount,
  };
}

export function depotJson(depot: DepotSummary) {
  const { latest } = depot;
  return {
    kind: 'depot' as const,
    id: depot.id,
    role: depot.role,
    bankCode: depot.bankCode,
    depotNumber: depot.depotNumber,
    displayName: depot.displayName,
    loginId: depot.loginId,
    synced: depot.synced,
    sharedBy: depot.sharedBy,
    latest:
      latest === null
        ? null
        : {
            statementDate: latest.statementDate,
            observedAt: latest.observedAt.toISOString(),
            total: optionalAmount(latest.totalMinor, latest.totalCurrency),
            holdingCount: latest.holdingCount,
          },
  };
}

export function holdingJson(holding: HoldingRecord) {
  const { valueMinor, valueCurrency, ...rest } = holding;
  return {
    position: rest.position,
    isin: rest.isin,
    wkn: rest.wkn,
    name: rest.name,
    quantity: rest.quantity,
    quantityKind: rest.quantityKind,
    price: rest.price,
    priceKind: rest.priceKind,
    priceCurrency: rest.priceCurrency,
    priceDate: rest.priceDate,
    value: optionalAmount(valueMinor, valueCurrency),
    acquisitionPrice: rest.acquisitionPrice,
    acquisitionCurrency: rest.acquisitionCurrency,
  };
}

export function statementDetailJson(detail: StatementWithHoldings | undefined) {
  return detail === undefined
    ? { statement: null, holdings: [] }
    : { statement: statementJson(detail.statement), holdings: detail.holdings.map(holdingJson) };
}

import type { CashAccount, CoveredAccount, ForecastInput } from '../forecast/forecast-types';
import type { NetWorthOptions } from '../net-worth/figures';
import { netWorth } from '../net-worth/net-worth-total';
import type { ForecastSnapshot } from '../storage/postgres-forecast-reads';
import type { AccountFigures } from '../storage/postgres-net-worth-reads';
import { figureNow, netWorthItems } from './net-worth-items';

export type InputRefusal = 'notFound' | 'invalidRequest';

/** An account gives history when the user owns it and its login still syncs it (B1). */
function isHistoryAccount(account: AccountFigures): boolean {
  return account.role === 'owner' && account.synced;
}

/** The chosen cash accounts: each readable, owned and synced, all in one currency; by default the owned, synced checking accounts (B1). */
function cashAccountsOf(accounts: readonly AccountFigures[], ids: readonly string[] | undefined): AccountFigures[] | InputRefusal {
  const history = accounts.filter(isHistoryAccount);
  let chosen = history.filter((account) => account.accountKind === 'checking');
  if (ids !== undefined) {
    const picked = [...new Set(ids.map((id) => id.toLowerCase()))].map((id) => accounts.find((account) => account.id === id));
    if (picked.some((account) => account === undefined)) return 'notFound';
    chosen = picked.filter((account): account is AccountFigures => account !== undefined);
    if (!chosen.every(isHistoryAccount)) return 'invalidRequest';
  }
  return new Set(chosen.map((account) => account.currency)).size > 1 ? 'invalidRequest' : chosen;
}

function covered({ id, currency, coveredFrom, through }: AccountFigures): CoveredAccount {
  return { id, currency, coveredFrom, through };
}

function cash(account: AccountFigures): CashAccount {
  return { ...covered(account), currentMinor: account.current?.amountMinor ?? null };
}

/** Today's net worth and investments bucket in the forecast currency, with its items left out for having no amount (R8). */
function netWorthStart(snapshot: ForecastSnapshot, currency: string | undefined, options: NetWorthOptions) {
  const items = netWorthItems(snapshot.accounts, snapshot.depots, snapshot.manual);
  const inCurrency = items.map(figureNow).filter((item) => item.currency === currency);
  const { totals, missing } = netWorth(inCurrency, options);
  const total = totals.find((candidate) => candidate.currency === currency);
  return {
    netWorthMinor: total?.totalMinor ?? 0n,
    investmentsMinor: options.investments ? (total?.split.investments ?? 0n) : 0n,
    missing,
  };
}

export interface InputRequest {
  readonly today: string;
  readonly months: number;
  readonly accounts: readonly string[] | undefined;
  readonly options: NetWorthOptions;
}

/** The rules' input from one snapshot, or the refusal of the chosen cash accounts. */
export function forecastInput(snapshot: ForecastSnapshot, request: InputRequest): ForecastInput | InputRefusal {
  const chosen = cashAccountsOf(snapshot.accounts, request.accounts);
  if (typeof chosen === 'string') return chosen;
  return {
    today: request.today,
    months: request.months,
    cashAccounts: chosen.map(cash),
    historyAccounts: snapshot.accounts.filter(isHistoryAccount).map(covered),
    sums: snapshot.sums,
    bookings: snapshot.bookings,
    events: snapshot.events,
    assumptions: snapshot.assumptions,
    ...netWorthStart(snapshot, chosen[0]?.currency, request.options),
  };
}

import { accountDay } from '../banking/fints/checks';
import {
  addDays,
  daysOfMonth,
  isCalendarMonth,
  lastDayOfPreviousMonth,
  monthEndsBefore,
  monthOf,
  previousMonth,
} from '../dates/calendar-month';
import { cashSeries } from '../net-worth/cash-series';
import type { ItemFigure, NetWorthOptions } from '../net-worth/figures';
import { netWorth } from '../net-worth/net-worth-total';
import type { AccountFigures, PostgresNetWorthReads } from '../storage/postgres-net-worth-reads';
import type { BankLoginReads } from './bank-login-reads';
import { figureAt, figureNow, type NetWorthItem, netWorthItems } from './net-worth-items';
import { type Overview, overviewOf } from './overview-groups';

export type { AccountEntry, BankGroup, DepotEntry, Overview, OverviewEntry, SharedGroup, Subtotal } from './overview-groups';

type Figures = Pick<PostgresNetWorthReads, 'accounts' | 'depots'>;

type Logins = Pick<BankLoginReads, 'logins'>;

export interface HistoryPoint {
  readonly day: string;
  readonly totals: readonly { readonly currency: string; readonly amountMinor: bigint }[];
  readonly missing: readonly string[];
}

export interface NetWorthHistory {
  readonly points: readonly HistoryPoint[];
}

export interface CashDay {
  readonly day: string;
  readonly amountMinor: bigint | null;
}

export interface CashBalance {
  readonly month: string;
  readonly currency: string | null;
  readonly days: readonly CashDay[];
  readonly previousDays: readonly CashDay[];
  readonly current: { readonly amountMinor: bigint; readonly observedAt: Date } | null;
}

export const historyMonths = { min: 1, max: 36, fallback: 12 } as const;

function point(day: string, figures: readonly ItemFigure[], options: NetWorthOptions): HistoryPoint {
  const { totals, missing } = netWorth(figures, options);
  return { day, totals: totals.map(({ currency, totalMinor }) => ({ currency, amountMinor: totalMinor })), missing };
}

function isMonthCount(months: number): boolean {
  return Number.isInteger(months) && months >= historyMonths.min && months <= historyMonths.max;
}

function chosenAccounts(accounts: readonly AccountFigures[], ids: readonly string[] | undefined): AccountFigures[] | 'notFound' {
  if (ids === undefined) return accounts.filter((account) => account.role === 'owner' && account.accountKind === 'checking');
  const chosen = [...new Set(ids)].map((id) => accounts.find((account) => account.id === id));
  return chosen.some((account) => account === undefined) ? 'notFound' : (chosen as AccountFigures[]);
}

function currentSum(accounts: readonly AccountFigures[]): CashBalance['current'] {
  if (accounts.length === 0) return null;
  let amountMinor = 0n;
  let observedAt: Date | null = null;
  for (const { current } of accounts) {
    if (current === null) return null;
    amountMinor += current.amountMinor;
    if (observedAt === null || current.observedAt < observedAt) observedAt = current.observedAt;
  }
  return observedAt === null ? null : { amountMinor, observedAt };
}

function cashDays(accounts: readonly AccountFigures[], month: string): CashDay[] {
  const days = daysOfMonth(month);
  const series =
    accounts.length === 0
      ? days.map(() => null)
      : cashSeries(
          accounts.map((account) => account.history),
          days,
        );
  return days.map((day, index) => ({ day, amountMinor: series[index] ?? null }));
}

export class NetWorthReads {
  readonly #figures: Figures;
  readonly #logins: Logins;
  readonly #clock: () => Date;

  constructor(figures: Figures, logins: Logins, clock: () => Date) {
    this.#figures = figures;
    this.#logins = logins;
    this.#clock = clock;
  }

  async overview(userId: string, options: NetWorthOptions): Promise<Overview> {
    const monthEnd = lastDayOfPreviousMonth(this.#today());
    const items = await this.#items(userId, monthEnd);
    return overviewOf(items, await this.#logins.logins(userId), monthEnd, options);
  }

  async history(userId: string, months: number, options: NetWorthOptions): Promise<NetWorthHistory | 'invalidRequest'> {
    if (!isMonthCount(months)) return 'invalidRequest';
    const today = this.#today();
    const ends = monthEndsBefore(today, months);
    const items = await this.#items(userId, ends[0] ?? today);
    return {
      points: [
        ...ends.map((day) =>
          point(
            day,
            items.map((item) => figureAt(item, day)),
            options,
          ),
        ),
        point(today, items.map(figureNow), options),
      ],
    };
  }

  async cashBalance(
    userId: string,
    month: string | undefined,
    accountIds: readonly string[] | undefined,
  ): Promise<CashBalance | 'notFound' | 'invalidRequest'> {
    const chosenMonth = month ?? monthOf(this.#today());
    if (!isCalendarMonth(chosenMonth)) return 'invalidRequest';
    const previous = previousMonth(chosenMonth);
    const chosen = chosenAccounts(await this.#figures.accounts(userId, addDays(`${previous}-01`, -1)), accountIds);
    if (chosen === 'notFound') return 'notFound';
    const currencies = new Set(chosen.map((account) => account.currency));
    if (currencies.size > 1) return 'invalidRequest';
    return {
      month: chosenMonth,
      currency: [...currencies][0] ?? null,
      days: cashDays(chosen, chosenMonth),
      previousDays: cashDays(chosen, previous),
      current: currentSum(chosen),
    };
  }

  #today(): string {
    return accountDay(this.#clock());
  }

  async #items(userId: string, since: string): Promise<NetWorthItem[]> {
    const accounts = await this.#figures.accounts(userId, since);
    const depots = await this.#figures.depots(userId, since);
    return netWorthItems(accounts, depots);
  }
}

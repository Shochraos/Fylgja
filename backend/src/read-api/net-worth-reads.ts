import { accountDay } from '../banking/fints/checks';
import { isCalendarMonth, lastDayOfPreviousMonth, monthEndsBefore, monthOf } from '../dates/calendar-month';
import type { ItemFigure, NetWorthOptions } from '../net-worth/figures';
import { netWorth } from '../net-worth/net-worth-total';
import type { ManualHoldings, PostgresManualReads } from '../storage/postgres-manual-reads';
import type { PostgresNetWorthReads } from '../storage/postgres-net-worth-reads';
import type { BankLoginReads } from './bank-login-reads';
import { type CashBalance, cashBalanceOf, cashBalanceSince } from './cash-balance';
import { figureAt, figureNow, type NetWorthItem, netWorthItems } from './net-worth-items';
import { type Overview, overviewOf } from './overview-groups';

type Figures = Pick<PostgresNetWorthReads, 'accounts' | 'depots'>;

type Manual = Pick<PostgresManualReads, 'figures'>;

type Logins = Pick<BankLoginReads, 'logins'>;

export interface HistoryPoint {
  readonly day: string;
  readonly totals: readonly { readonly currency: string; readonly amountMinor: bigint }[];
  readonly missing: readonly string[];
}

export interface NetWorthHistory {
  readonly points: readonly HistoryPoint[];
}

export const historyMonths = { min: 1, max: 36, fallback: 12 } as const;

function point(day: string, figures: readonly ItemFigure[], options: NetWorthOptions): HistoryPoint {
  const { totals, missing } = netWorth(figures, options);
  return { day, totals: totals.map(({ currency, totalMinor }) => ({ currency, amountMinor: totalMinor })), missing };
}

function isMonthCount(months: number): boolean {
  return Number.isInteger(months) && months >= historyMonths.min && months <= historyMonths.max;
}

export class NetWorthReads {
  readonly #figures: Figures;
  readonly #manual: Manual;
  readonly #logins: Logins;
  readonly #clock: () => Date;

  constructor(figures: Figures, manual: Manual, logins: Logins, clock: () => Date) {
    this.#figures = figures;
    this.#manual = manual;
    this.#logins = logins;
    this.#clock = clock;
  }

  async overview(userId: string, options: NetWorthOptions): Promise<Overview> {
    const monthEnd = lastDayOfPreviousMonth(this.#today());
    const { items, manual } = await this.#items(userId, monthEnd);
    return overviewOf(items, await this.#logins.logins(userId), manual.banks, monthEnd, options);
  }

  async history(userId: string, months: number, options: NetWorthOptions): Promise<NetWorthHistory | 'invalidRequest'> {
    if (!isMonthCount(months)) return 'invalidRequest';
    const today = this.#today();
    const ends = monthEndsBefore(today, months);
    const { items } = await this.#items(userId, ends[0] ?? today);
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
    return cashBalanceOf(await this.#figures.accounts(userId, cashBalanceSince(chosenMonth)), chosenMonth, accountIds);
  }

  #today(): string {
    return accountDay(this.#clock());
  }

  async #items(userId: string, since: string): Promise<{ items: NetWorthItem[]; manual: ManualHoldings }> {
    const accounts = await this.#figures.accounts(userId, since);
    const depots = await this.#figures.depots(userId, since);
    const manual = await this.#manual.figures(userId, since);
    return { items: netWorthItems(accounts, depots, manual.accounts), manual };
  }
}

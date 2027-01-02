import {
  type AccountTransfers,
  type SpendingTotal,
  spendingTotals,
  type UncategorizedIncome,
  uncategorizedIncome,
} from '../categories/spending';
import { addDays, lastDayOfPreviousMonth, monthRange } from '../dates/calendar-month';
import type { MonthSpendingRow, PostgresSpendingReads, SpendingQuery } from '../storage/postgres-spending-reads';

type Rows = Pick<PostgresSpendingReads, 'monthlyRows' | 'periodRows'>;

export interface MonthlyQuery {
  readonly from: string;
  readonly to: string;
  readonly accounts: readonly string[] | undefined;
}

export interface PeriodSpending {
  readonly totals: readonly SpendingTotal[];
  readonly uncategorizedIncome: readonly UncategorizedIncome[];
  readonly transfers: readonly AccountTransfers[];
}

export interface MonthSpending {
  readonly month: string;
  readonly totals: readonly SpendingTotal[];
}

function lastDayOf(month: string): string {
  return lastDayOfPreviousMonth(addDays(`${month}-01`, 31));
}

function byMonth(rows: readonly MonthSpendingRow[]): Map<string, MonthSpendingRow[]> {
  const months = new Map<string, MonthSpendingRow[]>();
  for (const row of rows) {
    const group = months.get(row.month);
    if (group === undefined) months.set(row.month, [row]);
    else group.push(row);
  }
  return months;
}

export class SpendingReads {
  readonly #store: Rows;

  constructor(store: Rows) {
    this.#store = store;
  }

  async period(userId: string, query: SpendingQuery): Promise<PeriodSpending | 'notFound'> {
    const rows = await this.#store.periodRows(userId, query);
    if (rows === 'notFound') return rows;
    return {
      totals: spendingTotals(rows.spending),
      uncategorizedIncome: uncategorizedIncome(rows.spending),
      transfers: rows.transfers,
    };
  }

  async monthly(userId: string, query: MonthlyQuery): Promise<readonly MonthSpending[] | 'notFound'> {
    const rows = await this.#store.monthlyRows(userId, { ...query, from: `${query.from}-01`, to: lastDayOf(query.to) });
    if (rows === 'notFound') return rows;
    const months = byMonth(rows);
    return monthRange(query.from, query.to).map((month) => ({ month, totals: spendingTotals(months.get(month) ?? []) }));
  }
}

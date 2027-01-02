import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';
import { type Categories, spendingQueryKey, transactionsQueryKey } from './dashboard-reads';
import type { DayRange, MonthRange } from './spending-periods';

// The Categories page's reads. The categories read (`useCategories`, key
// `['categories']`) and the transactions root stay with the dashboard reads, so
// each key has one owner; spending has its own root `['spending']`, which the
// category writes and a finished bank run read again.

export { spendingQueryKey, useCategories } from './dashboard-reads';

export type Category = Categories['categories'][number];
export type Spending = InferResponseType<Api['api']['spending']['$get'], 200>;
export type SpendingTotal = Spending['totals'][number];
export type UncategorizedIncome = Spending['uncategorizedIncome'][number];
export type AccountTransfers = Spending['transfers'][number];
export type MonthlySpending = InferResponseType<Api['api']['spending']['monthly']['$get'], 200>;
export type TransactionsPage = InferResponseType<Api['api']['transactions']['$get'], 200>;
export type TransactionEntry = TransactionsPage['transactions'][number];
export type BookedEntry = Extract<TransactionEntry, { kind: 'booked' }>;
export type PendingEntry = Extract<TransactionEntry, { kind: 'pending' }>;
/** Who chose a category that is not the user's own choice yet: a payee the user had sorted before, or the model. */
export type AutomaticSource = Exclude<BookedEntry['categorySource'], 'user' | null>;

/** The source of an automatic category; `undefined` for the user's own choice and for no category. */
export function automaticSource(source: BookedEntry['categorySource']): AutomaticSource | undefined {
  return source === null || source === 'user' ? undefined : source;
}

/** The accounts a spending read counts; `null` is every account the user owns or co-owns. */
type CountedAccounts = readonly string[] | null;

const accountsQuery = (accounts: CountedAccounts) => (accounts === null ? {} : { accounts: accounts.join(',') });

export interface SpendingOptions {
  readonly accounts: CountedAccounts;
  /** `false` holds the read back; default `true`. */
  readonly enabled?: boolean;
}

/** Spending per category and currency of `accounts` over `range` (at most 366 days), and the transfers of every owned account. */
export function useSpending(range: DayRange, { accounts, enabled = true }: SpendingOptions) {
  return useQuery({
    queryKey: [...spendingQueryKey, 'period', range.from, range.to, accounts],
    enabled,
    queryFn: async () => {
      const response = await api.api.spending.$get({ query: { from: range.from, to: range.to, ...accountsQuery(accounts) } });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

/** Spending per category and currency of `accounts` for each month of `months` (`YYYY-MM`, at most 36). */
export function useMonthlySpending(months: MonthRange, accounts: CountedAccounts) {
  return useQuery({
    queryKey: [...spendingQueryKey, 'monthly', months.from, months.to, accounts],
    queryFn: async () => {
      const response = await api.api.spending.monthly.$get({ query: { from: months.from, to: months.to, ...accountsQuery(accounts) } });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

export type TransactionFilter = 'all' | 'uncategorized' | 'automatic' | 'pending';
export type TransactionSort = 'newest' | 'oldest';

export interface TransactionsPageParams extends DayRange {
  /** The chosen accounts; `null` is every account the user owns or co-owns. */
  readonly accounts: readonly string[] | null;
  /** The search text as typed; a blank one searches nothing. */
  readonly search: string;
  readonly filter: TransactionFilter;
  readonly sort: TransactionSort;
  /** From 1. */
  readonly page: number;
  /** Rows per page, 1 to 50. */
  readonly limit: number;
}

/** The query string of a table page; a blank search and "all accounts" are left out (the API refuses a blank search). */
export function transactionsPageQuery(params: TransactionsPageParams): Record<string, string> {
  const search = params.search.trim();
  return {
    from: params.from,
    to: params.to,
    ...(params.accounts === null ? {} : { accounts: params.accounts.join(',') }),
    ...(search === '' ? {} : { search }),
    filter: params.filter,
    sort: params.sort,
    page: String(params.page),
    limit: String(params.limit),
  };
}

/** One page of the transactions table with the count per filter; the previous answer stays while the next loads. */
export function useTransactionsPage(params: TransactionsPageParams) {
  const query = transactionsPageQuery(params);
  return useQuery({
    queryKey: [...transactionsQueryKey, 'page', query],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const response = await api.api.transactions.$get({ query });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

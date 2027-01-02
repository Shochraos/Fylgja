import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';

// The API reads behind the dashboard's cards. Each read has its own query-key
// root, so a finished bank run can refresh all of them (`use-refresh-after-runs.ts`).
// A read that a page option is part of keeps its previous answer as placeholder
// data while it reads for the changed option, so its card keeps its figures.

export type Overview = InferResponseType<Api['api']['overview']['$get'], 200>;
export type CashBalance = InferResponseType<Api['api']['cash-balance']['$get'], 200>;
export type NetWorthHistory = InferResponseType<Api['api']['net-worth']['history']['$get'], 200>;
export type RecentTransactions = InferResponseType<Api['api']['transactions']['$get'], 200>;
export type DepotLatest = InferResponseType<Api['api']['depots'][':id']['latest']['$get'], 200>;
export type Categories = InferResponseType<Api['api']['categories']['$get'], 200>;
export type ForecastDays = InferResponseType<Api['api']['forecast']['days']['$get'], 200>;
export type ForecastUpcoming = InferResponseType<Api['api']['forecast']['upcoming']['$get'], 200>;

export const overviewQueryKey = ['overview'] as const;
export const cashBalanceQueryKey = ['cash-balance'] as const;
export const netWorthHistoryQueryKey = ['net-worth-history'] as const;
export const depotLatestQueryKey = ['depot-latest'] as const;
export const transactionsQueryKey = ['transactions'] as const;
export const categoriesQueryKey = ['categories'] as const;
/** The Categories page's spending reads (`category-reads.ts`); defined here so the roots below need no import cycle. */
export const spendingQueryKey = ['spending'] as const;
/** The forecast reads; category writes read them again too, because categories decide transfers and income. */
export const forecastQueryKey = ['forecast'] as const;
/** The savings goals (`goal-reads.ts`): their figures follow bookings, balances and manual entries. */
export const goalsQueryKey = ['goals'] as const;
/** Automatic categories (`category-sorting.ts`): a sync can end while its sorting still runs. */
export const categorySortingQueryKey = ['category-sorting'] as const;

/**
 * Every read that depends on the tracked items and their bookings; a finished bank run,
 * tracking, untracking and deletions make each of them read again.
 */
export const dashboardQueryRoots = [
  overviewQueryKey,
  cashBalanceQueryKey,
  netWorthHistoryQueryKey,
  depotLatestQueryKey,
  transactionsQueryKey,
  categoriesQueryKey,
  spendingQueryKey,
  forecastQueryKey,
  goalsQueryKey,
  categorySortingQueryKey,
] as const;

/** What the net-worth figures count: depots, and credit cards subtracted. */
export interface CountedBuckets {
  readonly investments: boolean;
  readonly liabilities: boolean;
}

function bucketQuery({ investments, liabilities }: CountedBuckets) {
  return { investments: String(investments), liabilities: String(liabilities) };
}

/** The months `GET /api/net-worth/history` reaches back; `all` in the options means 36. */
export type HistoryMonths = 6 | 12 | 24 | 36;

/**
 * Keeps the previous answer while the same `month` is read for other accounts; another month's figures would stand
 * under the wrong name. Each month needs its own function: while TanStack Query gets the same one, it hands out the
 * placeholder it has without asking again, which would carry the answer into the next month.
 */
function keepForMonth(month: string) {
  return <T>(previous: T | undefined, query: { readonly queryKey: readonly unknown[] } | undefined): T | undefined =>
    query?.queryKey.includes(month) ? previous : undefined;
}

/** Bank groups, manual groups, shared items and the net worth. */
export function useOverview(options: CountedBuckets) {
  return useQuery({
    queryKey: [...overviewQueryKey, options.investments, options.liabilities],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const response = await api.api.overview.$get({ query: bucketQuery(options) });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

/** The summed daily cash balance of `month` (`YYYY-MM`); `accounts` `null` means the owned checking accounts. */
export function useCashBalance(month: string, accounts: readonly string[] | null) {
  return useQuery({
    queryKey: [...cashBalanceQueryKey, month, accounts],
    placeholderData: keepForMonth(month),
    queryFn: async () => {
      const response = await api.api['cash-balance'].$get({
        query: accounts === null ? { month } : { month, accounts: accounts.join(',') },
      });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

/**
 * The net worth at each of the last `months` month ends and today; `enabled` `false` holds the read back, and then no
 * previous answer stands in for it.
 */
export function useNetWorthHistory(months: HistoryMonths, options: CountedBuckets, enabled = true) {
  return useQuery({
    queryKey: [...netWorthHistoryQueryKey, months, options.investments, options.liabilities],
    enabled,
    ...(enabled ? { placeholderData: keepPreviousData } : {}),
    queryFn: async () => {
      const response = await api.api['net-worth'].history.$get({ query: { months: String(months), ...bucketQuery(options) } });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

/** The newest statement of depot `id` with its holdings; no statement before its first read. */
export function useDepotLatest(id: string) {
  return useQuery({
    queryKey: [...depotLatestQueryKey, id],
    queryFn: async () => {
      const response = await api.api.depots[':id'].latest.$get({ param: { id } });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

/**
 * The newest `limit` entries of the accounts the user owns or co-owns, and this month's uncategorised count;
 * `accounts` narrows them to those owned accounts, `null` reads every one.
 */
export function useRecentTransactions(limit: number, accounts: readonly string[] | null = null) {
  return useQuery({
    queryKey: [...transactionsQueryKey, limit, accounts],
    queryFn: async () => {
      const query = { limit: String(limit) };
      const response = await api.api.transactions.$get({
        query: accounts === null ? query : { ...query, accounts: accounts.join(',') },
      });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

/** The user's categories, Transfer first; `enabled` `false` holds the read back. */
export function useCategories(enabled = true) {
  return useQuery({
    queryKey: categoriesQueryKey,
    enabled,
    queryFn: async () => {
      const response = await api.api.categories.$get();
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

/**
 * The booked or projected cash and the entries of each day of `month` (`YYYY-MM`) for the cash accounts `accounts`.
 * `null` sends no read and answers `null` at once, so neither it nor the next choice of accounts shows the answer
 * from before.
 */
export function useForecastDays(month: string, accounts: readonly string[] | null) {
  return useQuery({
    queryKey: [...forecastQueryKey, 'days', month, accounts],
    queryFn: async () => {
      if (accounts === null) return null;
      const response = await api.api.forecast.days.$get({ query: { month, accounts: accounts.join(',') } });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    enabled: accounts !== null,
    initialData: accounts === null ? null : undefined,
    placeholderData: keepForMonth(month),
  });
}

/**
 * The next `limit` entries from tomorrow on and the next income for the cash accounts `accounts`; `null` sends no read
 * and answers `null` at once, as in `useForecastDays`. The next income does not depend on `limit`.
 */
export function useForecastUpcoming(accounts: readonly string[] | null, limit: number) {
  return useQuery({
    queryKey: [...forecastQueryKey, 'upcoming', accounts, limit],
    queryFn: async () => {
      if (accounts === null) return null;
      const response = await api.api.forecast.upcoming.$get({ query: { accounts: accounts.join(','), limit: String(limit) } });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    enabled: accounts !== null,
    initialData: accounts === null ? null : undefined,
    placeholderData: keepPreviousData,
  });
}

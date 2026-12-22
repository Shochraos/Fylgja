import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { apiError } from './api-errors';
import { type TransactionEntry, transactionsPageQuery } from './category-reads';
import { transactionsQueryKey } from './dashboard-reads';

// Every transaction of one day, for the forecast calendar's day dialog. The
// key lies under the transactions root, so a category write and a finished
// bank run read it again.

/** The most entries the API answers per page. */
const pageSize = 50;

/** The booked and pending entries of `day` (`YYYY-MM-DD`) on `accounts`, newest first, from as many pages as they fill. */
export function useDayTransactions(day: string, accounts: readonly string[]) {
  return useQuery({
    queryKey: [...transactionsQueryKey, 'day', day, accounts],
    queryFn: async () => {
      const entries: TransactionEntry[] = [];
      for (let page = 1; ; page += 1) {
        const query = transactionsPageQuery({
          from: day,
          to: day,
          accounts,
          search: '',
          filter: 'all',
          sort: 'newest',
          page,
          limit: pageSize,
        });
        const response = await api.api.transactions.$get({ query });
        if (response.status !== 200) throw await apiError(response);
        const { transactions, counts } = await response.json();
        entries.push(...transactions);
        // An empty page ends the read also when entries left while it ran.
        if (transactions.length === 0 || entries.length >= counts.all) return entries;
      }
    },
  });
}

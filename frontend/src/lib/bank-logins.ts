import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { apiError } from './api-errors';
import type { BankLogin } from './sync-state';

// The signed-in user's bank logins, read once and shared by the header sync
// menu, the sidebar summary and the Banks and sync tab.

export const bankLoginsQueryKey = ['bank-logins'] as const;

/** How often the list is read again while a run of any login is going. */
const runPollMilliseconds = 2_000;

function anyRunGoing(logins: readonly BankLogin[] | undefined): boolean {
  return logins?.some((login) => login.run !== null) ?? false;
}

export function useBankLogins() {
  return useQuery({
    queryKey: bankLoginsQueryKey,
    queryFn: async () => {
      const response = await api.api['bank-logins'].$get();
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).logins;
    },
    // Every 2 s while a run of any login is going; it stops once every run has ended.
    refetchInterval: (query) => (anyRunGoing(query.state.data) ? runPollMilliseconds : false),
  });
}

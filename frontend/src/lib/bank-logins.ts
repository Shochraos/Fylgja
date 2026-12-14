import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { apiError } from './api-errors';

// The signed-in user's bank logins, read once and shared by the header sync
// menu and the sidebar summary.

export const bankLoginsQueryKey = ['bank-logins'] as const;

export function useBankLogins() {
  return useQuery({
    queryKey: bankLoginsQueryKey,
    queryFn: async () => {
      const response = await api.api['bank-logins'].$get();
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).logins;
    },
  });
}

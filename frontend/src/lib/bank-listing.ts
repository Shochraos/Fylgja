import { useQuery } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';

// The last listing of a bank login: the accounts and depots the bank showed,
// whether the app can read each, and whether the user already tracks it.

export type BankListing = InferResponseType<Api['api']['bank-logins'][':id']['listing']['$get'], 200>;
export type ListedEntry = BankListing['entries'][number];

/** Every listing of `loginId`; one key per listing run, so a new run reads afresh. */
export const bankListingQueryKey = (loginId: string) => ['bank-listing', loginId] as const;

/**
 * The listing that the login's run `runStartedAt` produced. It is read only
 * once no run of the login is going (`enabled`).
 */
export function useBankListing(loginId: string, runStartedAt: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...bankListingQueryKey(loginId), runStartedAt],
    queryFn: async () => {
      const response = await api.api['bank-logins'][':id'].listing.$get({ param: { id: loginId } });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    enabled,
  });
}

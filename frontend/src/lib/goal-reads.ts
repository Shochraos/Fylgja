import { useQuery } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';
import { goalsQueryKey } from './dashboard-reads';

export type Goal = InferResponseType<Api['api']['goals']['$get'], 200>['goals'][number];

/** The user's savings goals with their figures today, active ones first, then by name. */
export function useGoals() {
  return useQuery({
    queryKey: goalsQueryKey,
    queryFn: async () => {
      const response = await api.api.goals.$get();
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).goals;
    },
  });
}

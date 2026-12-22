import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';
import { goalsQueryKey } from './dashboard-reads';

export type Goal = InferResponseType<Api['api']['goals']['$get'], 200>['goals'][number];
export type GoalBooking = InferResponseType<Api['api']['goals'][':id']['bookings']['$get'], 200>['bookings'][number];

export const goalBookingsPerPage = 10;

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

/** One page of the bookings tagged to the goal `id`, newest first; a new page keeps the previous one on screen until it arrives. */
export function useGoalBookings(id: string, page: number) {
  return useQuery({
    queryKey: [...goalsQueryKey, id, 'bookings', page],
    queryFn: async () => {
      const response = await api.api.goals[':id'].bookings.$get({
        param: { id },
        query: { limit: String(goalBookingsPerPage), page: String(page) },
      });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    placeholderData: keepPreviousData,
  });
}

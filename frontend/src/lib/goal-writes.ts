import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import type { InferRequestType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';
import { goalsQueryKey } from './dashboard-reads';

// The writes on savings goals. Each one stays busy until the goals are read
// again, so a dialog closes on the changed list.

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

export type NewGoal = InferRequestType<Api['api']['goals']['$post']>['json'];

/** Only the fields that change; at least one. */
export type GoalChange = InferRequestType<Api['api']['goals'][':id']['$patch']>['json'];

function readAgain(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: goalsQueryKey });
}

export function useCreateGoal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (goal: NewGoal): Promise<void> => {
      const response = await api.api.goals.$post({ json: goal });
      if (response.status !== 201) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient),
  });
}

export function useChangeGoal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, change }: { readonly id: string; readonly change: GoalChange }): Promise<void> => {
      const response = await api.api.goals[':id'].$patch({ param: { id }, json: change });
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient),
  });
}

/** Deletes the goal `id` with its tags; the bookings stay. */
export function useDeleteGoal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      const response = await api.api.goals[':id'].$delete({ param: { id } }, jsonHeaders);
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient),
  });
}

import { type QueryClient, useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import type { InferRequestType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';
import { goalsQueryKey, transactionsQueryKey } from './dashboard-reads';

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

/** A tag changes the goals with their bookings and the goal that a transaction names. */
async function readTagsAgain(queryClient: QueryClient): Promise<void> {
  await Promise.all([goalsQueryKey, transactionsQueryKey].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export interface GoalTag {
  /** At most 500 (`maxTaggedBookings` in backend/src/goals/goal-kinds.ts). */
  readonly bookings: readonly string[];
  /** `null` takes the bookings off their goals. */
  readonly goalId: string | null;
}

const tagWriteKey = ['goal-tags'] as const;

/** Tags bookings to a goal as the user's own choice, or takes them off their goals; all of them or none. */
export function useTagBookings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: tagWriteKey,
    // One at a time, so of two writes on the same booking the later one stays.
    scope: { id: 'goal-tags' },
    mutationFn: async ({ bookings, goalId }: GoalTag): Promise<void> => {
      const response = await api.api.goals.tags.$put({ json: { bookings: [...bookings], goalId } });
      if (response.status !== 204) throw await apiError(response);
    },
    // Also after a refusal: a booking or the goal may be gone.
    onSettled: () => readTagsAgain(queryClient),
  });
}

/** The tag writes that are not settled yet, in the order they were made; each counts until what it changed is read again. */
export function useUnsettledTags(): readonly GoalTag[] {
  return useMutationState({
    filters: { mutationKey: tagWriteKey, status: 'pending' },
    select: (mutation) => mutation.state.variables as GoalTag,
  });
}

/** Tags the bookings that match the goal `id` now; answers how many. */
export function useMatchGoal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string): Promise<number> => {
      const response = await api.api.goals[':id'].match.$post({ param: { id } }, jsonHeaders);
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).tagged;
    },
    onSettled: () => readTagsAgain(queryClient),
  });
}

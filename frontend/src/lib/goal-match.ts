import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';
import { readTagsAgain } from './goal-writes';

// The runs that search for more bookings of a goal. The state of the last run
// lies in the cache, so a run that goes on is known after its dialog closed.
// The goal's card reads the state again and again until the run ends.

export type GoalMatch = InferResponseType<Api['api']['goals'][':id']['match']['$get'], 200>;

/** How often the state is read again while a run goes. */
const runPollMilliseconds = 1_000;

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

const noRun: GoalMatch = { running: false, tagged: null };

/** Not under the root of the goals: what follows a run reads those again, and must not start this read over. */
const matchQueryKey = (goalId: string) => ['goal-match', goalId] as const;

/** The state of the last run on the goal. A read that finds a run ended first reads again what the run has changed. */
function matchQuery(queryClient: QueryClient, goalId: string) {
  const queryKey = matchQueryKey(goalId);
  return queryOptions({
    queryKey,
    queryFn: async (): Promise<GoalMatch> => {
      const response = await api.api.goals[':id'].match.$get({ param: { id: goalId } });
      if (response.status !== 200 && response.status !== 404) throw await apiError(response);
      // The run of a goal that is gone has ended for this page. Reading the goals again then takes its card away.
      const match = response.status === 404 ? noRun : await response.json();
      if (!match.running && queryClient.getQueryData<GoalMatch>(queryKey)?.running === true) await readTagsAgain(queryClient);
      return match;
    },
  });
}

/** The state of the last run on the goal; also tells of a run that another tab asked for. */
export function useGoalMatch(goalId: string, enabled: boolean) {
  return useQuery({ ...matchQuery(useQueryClient(), goalId), enabled });
}

/** Follows a run on the goal to its end. Reads nothing while none is known to go. */
export function useFollowGoalMatch(goalId: string): void {
  useQuery({
    ...matchQuery(useQueryClient(), goalId),
    enabled: ({ state }) => state.data?.running === true,
    refetchInterval: runPollMilliseconds,
  });
}

/** Asks for a run on the goal. It counts as going until a read that started after the request says otherwise. */
export function useRequestGoalMatch(goalId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<void> => {
      const response = await api.api.goals[':id'].match.$post({ param: { id: goalId } }, jsonHeaders);
      const status: number = response.status;
      if (status !== 202) throw await apiError(response);
    },
    onSuccess: () => {
      const queryKey = matchQueryKey(goalId);
      void queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<GoalMatch>(queryKey, { running: true, tagged: null });
      void queryClient.invalidateQueries({ queryKey });
    },
  });
}

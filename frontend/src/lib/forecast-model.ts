import { type QueryClient, useIsMutating, useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';
import { forecastQueryKey } from './dashboard-reads';

// The runs of the model that forecasts the cash: whether it is on, whether a
// run goes and how the last one ended, and the request for a run. The page,
// not the panel, follows a run to its end (`hooks/use-forecast-run.ts`).

export type ForecastModel = InferResponseType<Api['api']['forecast']['model']['$get'], 200>;

/** Under the forecast root, so a finished bank run, which a run of the model follows, reads the state again. */
export const forecastModelQueryKey = [...forecastQueryKey, 'model'] as const;

/** How often the state is read again while a run goes. */
const runPollMilliseconds = 1_000;

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

/** The state of the runs, read every second while one goes; `enabled` `false` holds the read back. */
export function useForecastModel(enabled = true) {
  return useQuery({
    queryKey: forecastModelQueryKey,
    enabled,
    queryFn: async () => {
      const response = await api.api.forecast.model.$get();
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    refetchInterval: (query) => (query.state.data?.running === true ? runPollMilliseconds : false),
  });
}

/**
 * Tells the state that the server has just been given a reason for a run. The run counts as going until a read that
 * started after this says otherwise. A state that was never read stays unknown until that read.
 */
export function expectForecastRun(queryClient: QueryClient): void {
  void queryClient.cancelQueries({ queryKey: forecastModelQueryKey });
  queryClient.setQueryData<ForecastModel>(forecastModelQueryKey, (state) => state && { ...state, running: true });
  void queryClient.invalidateQueries({ queryKey: forecastModelQueryKey });
}

const updateRequestKey = ['forecast-model', 'run'] as const;

/** Asks for a run. `asking` until the API has taken the request. */
export function useUpdateForecast() {
  const queryClient = useQueryClient();
  const request = useMutation({
    mutationKey: updateRequestKey,
    mutationFn: async (): Promise<void> => {
      const response = await api.api.forecast.model.run.$post(undefined, jsonHeaders);
      const status: number = response.status;
      if (status !== 202) throw await apiError(response);
    },
    onSuccess: () => expectForecastRun(queryClient),
  });
  return { ask: () => request.mutate(), asking: useIsMutating({ mutationKey: updateRequestKey }) > 0 };
}

export interface UpdateRequest {
  /** Rises with every request. */
  readonly id: number;
  readonly status: 'idle' | 'pending' | 'success' | 'error';
  readonly error: Error | null;
}

/** The newest request for a run in this tab, also after the panel that made it has closed. */
export function useNewestUpdateRequest(): UpdateRequest | undefined {
  return useMutationState({
    filters: { mutationKey: updateRequestKey },
    select: ({ mutationId, state }): UpdateRequest => ({ id: mutationId, status: state.status, error: state.error }),
  }).at(-1);
}

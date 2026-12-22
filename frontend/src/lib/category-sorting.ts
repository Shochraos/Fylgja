import { useIsMutating, useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError, reasonOf } from './api-errors';
import { messageFor } from './auth-messages';
import { categorySortingQueryKey, transactionsQueryKey } from './dashboard-reads';
import { isSessionReason } from './session';
import { showToast } from './toast';

// Automatic categories: the switch, how the last run ended, and the request
// for a run over older bookings. The page, not the panel, follows a run to its
// end (`hooks/use-sorting-run.ts`).

export type CategorySorting = InferResponseType<Api['api']['categories']['sorting']['$get'], 200>;

/** How often the state is read again while a run goes. */
const runPollMilliseconds = 1_000;

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

/** The switch and the state of the runs, read every second while one goes; `enabled` `false` holds the read back. */
export function useCategorySorting(enabled = true) {
  return useQuery({
    queryKey: categorySortingQueryKey,
    enabled,
    queryFn: async () => {
      const response = await api.api.categories.sorting.$get();
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    refetchInterval: (query) => (query.state.data?.running === true ? runPollMilliseconds : false),
  });
}

const switchWriteKey = ['category-sorting', 'switch'] as const;

/** Switches the sorting of new bookings. `shown` is the position under way, `undefined` while no write runs; it goes by itself after a refusal. */
export function useSortingSwitch() {
  const queryClient = useQueryClient();
  const write = useMutation({
    mutationKey: switchWriteKey,
    // One at a time, so the later of two quick changes stays.
    scope: { id: 'category-sorting-switch' },
    mutationFn: async (enabled: boolean): Promise<void> => {
      const response = await api.api.categories.sorting.$patch({ json: { enabled } });
      if (response.status !== 204) throw await apiError(response);
    },
    onError: (error, enabled) => {
      const reason = reasonOf(error);
      if (isSessionReason(reason)) return;
      showToast({ title: `Automatic categories were not switched ${enabled ? 'on' : 'off'}. ${messageFor(reason)}`, tone: 'failure' });
    },
    // The saved position stays when the read below fails.
    onSuccess: (_data, enabled) => {
      queryClient.setQueryData<CategorySorting>(categorySortingQueryKey, (state) => state && { ...state, enabled });
    },
    // Switching off removes the suggestions, which the transactions show.
    onSettled: (_data, _error, enabled) =>
      Promise.all(
        (enabled ? [categorySortingQueryKey] : [categorySortingQueryKey, transactionsQueryKey]).map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
  const shown = useMutationState({
    filters: { mutationKey: switchWriteKey, status: 'pending' },
    select: (mutation) => mutation.state.variables as boolean,
  }).at(-1);
  return { change: (enabled: boolean) => write.mutate(enabled), shown };
}

const runRequestKey = ['category-sorting', 'run'] as const;

/** Asks for a run over the bookings without a category, also from past months. `asking` until the API has taken the request. */
export function useSortOlderBookings() {
  const queryClient = useQueryClient();
  const request = useMutation({
    mutationKey: runRequestKey,
    mutationFn: async (): Promise<void> => {
      const response = await api.api.categories.sorting.run.$post(undefined, jsonHeaders);
      const status: number = response.status;
      if (status !== 202) throw await apiError(response);
    },
    onMutate: (): RunContext => ({ ranAt: queryClient.getQueryData<CategorySorting>(categorySortingQueryKey)?.ranAt ?? null }),
    onSuccess: () => {
      // The run counts as going until a read that started after the request says otherwise.
      void queryClient.cancelQueries({ queryKey: categorySortingQueryKey });
      queryClient.setQueryData<CategorySorting>(categorySortingQueryKey, (state) => state && { ...state, running: true });
      void queryClient.invalidateQueries({ queryKey: categorySortingQueryKey });
    },
  });
  return { ask: () => request.mutate(), asking: useIsMutating({ mutationKey: runRequestKey }) > 0 };
}

interface RunContext {
  /** When the last stored run had ended before the request; `null` when there was none. */
  readonly ranAt: string | null;
}

export interface RunRequest extends RunContext {
  /** Rises with every request. */
  readonly id: number;
  readonly status: 'idle' | 'pending' | 'success' | 'error';
  readonly error: Error | null;
}

/** The newest request for a run in this tab, also after the panel that made it has closed. */
export function useNewestRunRequest(): RunRequest | undefined {
  return useMutationState({
    filters: { mutationKey: runRequestKey },
    select: ({ mutationId, state }): RunRequest => ({
      id: mutationId,
      status: state.status,
      error: state.error,
      ranAt: (state.context as RunContext | undefined)?.ranAt ?? null,
    }),
  }).at(-1);
}

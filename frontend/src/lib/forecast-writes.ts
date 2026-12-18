import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { ApiError, apiError } from './api-errors';
import { forecastQueryKey } from './dashboard-reads';
import { type Assumptions, forecastAssumptionsQueryKey, type PlannedEvent } from './forecast-reads';

// The forecast's writes: the assumptions and the planned events. Each one
// reads every forecast read again (the summary, the months, the calendar, the
// dashboard's projection and Coming up) and stays busy until they answered.

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

export type NewPlannedEvent = Omit<PlannedEvent, 'id'>;

/** Only the fields that change; at least one. */
export type PlannedEventChange = Partial<NewPlannedEvent>;

const assumptionsMutationKey = ['forecast-assumptions'] as const;

/** Per query client: the assumptions the server last confirmed, kept while saves are pending. */
const confirmedAssumptions = new WeakMap<QueryClient, Assumptions>();

/** Assumption saves waiting or under way, the calling one included while its callbacks run. */
function pendingAssumptionSaves(queryClient: QueryClient): number {
  return queryClient.isMutating({ mutationKey: assumptionsMutationKey });
}

/**
 * Starts a save of `change` over `current`, the assumptions shown: the first save of a run remembers them as the
 * last confirmed ones, which each save builds its body on when it is sent. A save that starts while the last one
 * still waits for the forecast's reread finds them kept.
 */
export function beginAssumptionSave(queryClient: QueryClient, current: Assumptions): void {
  if (pendingAssumptionSaves(queryClient) === 0 || !confirmedAssumptions.has(queryClient)) {
    confirmedAssumptions.set(queryClient, current);
  }
}

async function settleSaved(queryClient: QueryClient, saved: Assumptions): Promise<void> {
  confirmedAssumptions.set(queryClient, saved);
  // A later save settles the page.
  if (pendingAssumptionSaves(queryClient) > 1) return;
  // A read that started before the save would answer the old assumptions.
  void queryClient.cancelQueries({ queryKey: forecastAssumptionsQueryKey });
  queryClient.setQueryData(forecastAssumptionsQueryKey, saved);
  try {
    await queryClient.invalidateQueries({ queryKey: forecastQueryKey });
  } finally {
    // The save stays pending through the reread: a change made meanwhile builds on the kept assumptions.
    if (pendingAssumptionSaves(queryClient) <= 1) confirmedAssumptions.delete(queryClient);
  }
}

/** The fields that the assumption saves still waiting or under way change, apart from the save of `change`. */
function fieldsOfOtherSaves(queryClient: QueryClient, change: Partial<Assumptions>): Set<string> {
  const others = queryClient
    .getMutationCache()
    .findAll({ mutationKey: assumptionsMutationKey, status: 'pending' })
    .filter((mutation) => mutation.state.variables !== change);
  return new Set(others.flatMap((mutation) => Object.keys(mutation.state.variables ?? {})));
}

function settleFailed(queryClient: QueryClient, change: Partial<Assumptions>): void {
  const confirmed = confirmedAssumptions.get(queryClient);
  if (pendingAssumptionSaves(queryClient) > 1) {
    // A later save is waiting: only this change's fields go back to the confirmed values, and only those
    // the later saves leave alone; a field a later save changes keeps the value that save sends.
    const current = queryClient.getQueryData<Assumptions>(forecastAssumptionsQueryKey);
    if (confirmed !== undefined && current !== undefined) {
      const later = fieldsOfOtherSaves(queryClient, change);
      const keys = Object.keys(change).filter((key) => !later.has(key));
      const restored = Object.fromEntries(keys.map((key) => [key, confirmed[key as keyof Assumptions]]));
      queryClient.setQueryData(forecastAssumptionsQueryKey, { ...current, ...restored });
    }
    return;
  }
  confirmedAssumptions.delete(queryClient);
  if (confirmed !== undefined) queryClient.setQueryData(forecastAssumptionsQueryKey, confirmed);
  // Not awaited: the failure shows at once, also when the reread fails too.
  void queryClient.invalidateQueries({ queryKey: forecastQueryKey });
}

/**
 * Saves a change to the assumptions: the API replaces the whole object, built when the save is sent from the
 * assumptions the server last confirmed plus this change, so a failed earlier save never travels with a later one.
 * Saves reach the server in the order they were made; the last one to settle puts the confirmed assumptions in the
 * cache and reads every forecast read again. Call `beginAssumptionSave` before each save.
 */
export function useSaveAssumptions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: assumptionsMutationKey,
    scope: { id: 'forecast-assumptions' },
    mutationFn: async (change: Partial<Assumptions>): Promise<Assumptions> => {
      // `beginAssumptionSave` keeps a snapshot from before the first pending save until the last one settled.
      const confirmed = confirmedAssumptions.get(queryClient);
      if (confirmed === undefined) throw new ApiError('unknown');
      const response = await api.api.forecast.assumptions.$put({ json: { ...confirmed, ...change } });
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).assumptions;
    },
    onSuccess: (saved) => settleSaved(queryClient, saved),
    onError: (_error, change) => settleFailed(queryClient, change),
  });
}

/** Adds a planned event; answers it with its ID. */
export function useCreateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (event: NewPlannedEvent): Promise<PlannedEvent> => {
      const response = await api.api.forecast.events.$post({ json: event });
      if (response.status !== 201) throw await apiError(response);
      return (await response.json()).event;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: forecastQueryKey }),
  });
}

/** Changes the fields `change` names of the planned event `id`. */
export function useUpdateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, change }: { readonly id: string; readonly change: PlannedEventChange }): Promise<PlannedEvent> => {
      const response = await api.api.forecast.events[':id'].$patch({ param: { id }, json: change });
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).event;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: forecastQueryKey }),
  });
}

/** Deletes the planned event `id`. */
export function useDeleteEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      const response = await api.api.forecast.events[':id'].$delete({ param: { id } }, jsonHeaders);
      if (response.status !== 204) throw await apiError(response);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: forecastQueryKey }),
  });
}

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { apiError } from './api-errors';
import { forecastQueryKey } from './dashboard-reads';
import type { Assumptions, PlannedEvent } from './forecast-reads';

// The forecast's writes: the assumptions and the planned events. Each one
// reads every forecast read again (the summary, the months, the calendar, the
// dashboard's projection and Coming up) and stays busy until they answered.

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

export type NewPlannedEvent = Omit<PlannedEvent, 'id'>;

/** Only the fields that change; at least one. */
export type PlannedEventChange = Partial<NewPlannedEvent>;

/** Replaces the assumptions with the full object `assumptions`; saves reach the server in the order they were made. */
export function useSaveAssumptions() {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: 'forecast-assumptions' },
    mutationFn: async (assumptions: Assumptions): Promise<Assumptions> => {
      const response = await api.api.forecast.assumptions.$put({ json: assumptions });
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).assumptions;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: forecastQueryKey }),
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

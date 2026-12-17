import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { type Assumptions, forecastAssumptionsQueryKey } from './forecast-reads';
import { useSaveAssumptions } from './forecast-writes';

// One assumption changed from the forecast panel: the full object the API
// replaces, built from the cache at call time plus the change, shown at once
// and saved. Two changes made before a reread then both reach the server,
// because the second builds on the first; a failed save reads the stored
// assumptions again (`useSaveAssumptions` invalidates every forecast read).

export interface AssumptionChange {
  /** Saves `next` over the cached assumptions; does nothing until they are loaded. */
  readonly change: (next: Partial<Assumptions>) => void;
  /** The last save's failure, if it failed. */
  readonly error: Error | null;
}

export function useAssumptionChange(): AssumptionChange {
  const queryClient = useQueryClient();
  const save = useSaveAssumptions();
  const { mutate } = save;
  const change = useCallback(
    (next: Partial<Assumptions>) => {
      const current = queryClient.getQueryData<Assumptions>(forecastAssumptionsQueryKey);
      if (current === undefined) return;
      const assumptions = { ...current, ...next };
      // A read in flight would put the old assumptions back over the change.
      void queryClient.cancelQueries({ queryKey: forecastAssumptionsQueryKey });
      queryClient.setQueryData(forecastAssumptionsQueryKey, assumptions);
      mutate(assumptions);
    },
    [queryClient, mutate],
  );
  return { change, error: save.error };
}

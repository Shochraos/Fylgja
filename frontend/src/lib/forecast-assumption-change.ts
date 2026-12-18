import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { type Assumptions, forecastAssumptionsQueryKey } from './forecast-reads';
import { beginAssumptionSave, useSaveAssumptions } from './forecast-writes';

// One assumption changed from the forecast panel: shown at once over the
// cached assumptions and saved (`useSaveAssumptions` builds the body the API
// replaces from the confirmed assumptions when the save is sent). A failed
// save puts the confirmed values back and tells its own caller, also while
// another field saves.

export interface AssumptionChangeOptions {
  /** What to change over while the assumptions' own read has no answer (the forecast's copy of them). */
  readonly base?: Assumptions;
  /** Runs when this change's save fails. */
  readonly onFailure?: (error: Error) => void;
  /** Runs once this change's save has answered, after `onFailure`. */
  readonly onSettled?: () => void;
}

export interface AssumptionChange {
  /** Saves `next` over the cached assumptions, else over `base`; does nothing without either. */
  readonly change: (next: Partial<Assumptions>, options?: AssumptionChangeOptions) => void;
  /** The last save's failure, if it failed. */
  readonly error: Error | null;
}

export function useAssumptionChange(): AssumptionChange {
  const queryClient = useQueryClient();
  const save = useSaveAssumptions();
  const { mutateAsync } = save;
  const change = useCallback(
    (next: Partial<Assumptions>, { base, onFailure, onSettled }: AssumptionChangeOptions = {}) => {
      const current = queryClient.getQueryData<Assumptions>(forecastAssumptionsQueryKey) ?? base;
      if (current === undefined) return;
      beginAssumptionSave(queryClient, current);
      // A read in flight would put the old assumptions back over the change.
      void queryClient.cancelQueries({ queryKey: forecastAssumptionsQueryKey });
      queryClient.setQueryData(forecastAssumptionsQueryKey, { ...current, ...next });
      // The promise, not `mutate`'s callbacks: those reach only the latest save of this observer.
      mutateAsync(next)
        .catch((error: Error) => onFailure?.(error))
        .finally(() => onSettled?.());
    },
    [queryClient, mutateAsync],
  );
  return { change, error: save.error };
}

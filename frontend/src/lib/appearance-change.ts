import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { apiError } from './api-errors';
import { type Me, meQueryKey } from './session';

// Changing the account's theme or colour scheme. The cached user takes the new
// value at once, so the page changes on the click; the saves run one after the
// other, so the server and the page both end on the latest choice. When the
// last save fails, the page goes back to the preferences the server last
// confirmed.

export type Appearance = Pick<Me['preferences'], 'theme' | 'colourScheme'>;
export type AppearanceChange = Partial<Appearance>;

const preferencesMutationKey = ['preferences'] as const;

/** Per query client: the preferences the server last confirmed, kept while changes are pending. */
const confirmedPreferences = new WeakMap<QueryClient, Me['preferences']>();

function setPreferences(queryClient: QueryClient, update: (preferences: Me['preferences']) => Me['preferences']): void {
  queryClient.setQueryData<Me | null>(meQueryKey, (me) => me && { ...me, preferences: update(me.preferences) });
}

/** Preference changes waiting or under way, the calling one included while its callbacks run. */
function pendingChanges(queryClient: QueryClient): number {
  return queryClient.isMutating({ mutationKey: preferencesMutationKey });
}

/** Saves theme and scheme changes; `change` shows the new value at once. */
export function useAppearanceChange() {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: preferencesMutationKey,
    scope: { id: preferencesMutationKey[0] },
    mutationFn: async (change: AppearanceChange) => {
      const response = await api.api.preferences.$patch({ json: change });
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).preferences;
    },
    onSuccess: (preferences) => {
      confirmedPreferences.set(queryClient, preferences);
      // A later change settles the page.
      if (pendingChanges(queryClient) > 1) return;
      confirmedPreferences.delete(queryClient);
      setPreferences(queryClient, () => preferences);
    },
    onError: () => {
      if (pendingChanges(queryClient) > 1) return;
      const confirmed = confirmedPreferences.get(queryClient);
      confirmedPreferences.delete(queryClient);
      if (confirmed !== undefined) setPreferences(queryClient, () => confirmed);
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
  });

  const change = (next: AppearanceChange): void => {
    const shown = queryClient.getQueryData<Me | null>(meQueryKey)?.preferences;
    // The first change of a run remembers what the server confirmed before it.
    if (pendingChanges(queryClient) === 0 && shown !== undefined) confirmedPreferences.set(queryClient, shown);
    void queryClient.cancelQueries({ queryKey: meQueryKey });
    setPreferences(queryClient, (preferences) => ({ ...preferences, ...next }));
    mutation.mutate(next);
  };

  return { change, error: mutation.error, isError: mutation.isError };
}

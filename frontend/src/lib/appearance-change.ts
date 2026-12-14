import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { apiError } from './api-errors';
import { type Me, meQueryKey } from './session';

// Changing the account's theme or colour scheme. The cached user takes the new
// value at once, so the page changes on the click; the saves run one after the
// other, so the server and the page both end on the latest choice.

export type Appearance = Pick<Me['preferences'], 'theme' | 'colourScheme'>;
export type AppearanceChange = Partial<Appearance>;

const preferencesMutationKey = ['preferences'] as const;

interface ChangeInput {
  readonly change: AppearanceChange;
  /** The preferences shown before this change, restored when it fails. */
  readonly previous: Me['preferences'] | undefined;
}

function setPreferences(queryClient: QueryClient, update: (preferences: Me['preferences']) => Me['preferences']): void {
  queryClient.setQueryData<Me | null>(meQueryKey, (me) => me && { ...me, preferences: update(me.preferences) });
}

/** Whether another preference change is waiting or under way; the latest one settles the page. */
function laterChangePending(queryClient: QueryClient): boolean {
  return queryClient.isMutating({ mutationKey: preferencesMutationKey }) > 1;
}

/** Saves theme and scheme changes; `change` shows the new value at once. */
export function useAppearanceChange() {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: preferencesMutationKey,
    scope: { id: preferencesMutationKey[0] },
    mutationFn: async ({ change }: ChangeInput) => {
      const response = await api.api.preferences.$patch({ json: change });
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).preferences;
    },
    onSuccess: (preferences) => {
      if (!laterChangePending(queryClient)) setPreferences(queryClient, () => preferences);
    },
    onError: (_error, { previous }) => {
      if (laterChangePending(queryClient)) return;
      if (previous !== undefined) setPreferences(queryClient, () => previous);
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
  });

  const change = (next: AppearanceChange): void => {
    const previous = queryClient.getQueryData<Me | null>(meQueryKey)?.preferences;
    void queryClient.cancelQueries({ queryKey: meQueryKey });
    setPreferences(queryClient, (preferences) => ({ ...preferences, ...next }));
    mutation.mutate({ change: next, previous });
  };

  return { change, error: mutation.error, isError: mutation.isError };
}

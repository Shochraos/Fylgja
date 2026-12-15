import { type QueryClient, type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { ApiError, apiError } from './api-errors';
import { type Me, meQueryKey } from './session';

// Saving the account's preferences. Every save, from any card, shares one
// mutation key and scope, so saves reach the server one after the other in
// click order. Instant changes (theme, scheme, the display switches, the start
// page) show the new value at once; form saves (language, week start) show it
// when the server confirms it. When the last pending save fails, the page goes
// back to the preferences the server last confirmed.

type Preferences = Me['preferences'];

export type InstantPreferences = Pick<Preferences, 'theme' | 'colourScheme' | 'hideAmounts' | 'compactTables' | 'startPage'>;
export type FormPreferences = Pick<Preferences, 'locale' | 'weekStart'>;

const preferencesMutationKey = ['preferences'] as const;
const preferencesScope = { id: preferencesMutationKey[0] };

/** Per query client: the preferences the server last confirmed, kept while changes are pending. */
const confirmedPreferences = new WeakMap<QueryClient, Preferences>();

function setPreferences(queryClient: QueryClient, update: (preferences: Preferences) => Preferences): void {
  queryClient.setQueryData<Me | null>(meQueryKey, (me) => me && { ...me, preferences: update(me.preferences) });
}

/** Preference saves waiting or under way, the calling one included while its callbacks run. */
function pendingChanges(queryClient: QueryClient): number {
  return queryClient.isMutating({ mutationKey: preferencesMutationKey });
}

/** Remembers the preferences shown now as the confirmed ones. */
function rememberShown(queryClient: QueryClient): void {
  const shown = queryClient.getQueryData<Me | null>(meQueryKey)?.preferences;
  if (shown !== undefined) confirmedPreferences.set(queryClient, shown);
}

/** Sends one change; any failure, a network one included, is an `ApiError`. */
async function savePreferences(change: Partial<Preferences>): Promise<Preferences> {
  try {
    const response = await api.api.preferences.$patch({ json: change });
    if (response.status !== 200) throw await apiError(response);
    return (await response.json()).preferences;
  } catch (error) {
    throw error instanceof ApiError ? error : new ApiError('unknown');
  }
}

function settleSaved(queryClient: QueryClient, preferences: Preferences): void {
  confirmedPreferences.set(queryClient, preferences);
  // A later change settles the page.
  if (pendingChanges(queryClient) > 1) return;
  confirmedPreferences.delete(queryClient);
  // A read of the user that started before the save would answer the old preferences.
  void queryClient.cancelQueries({ queryKey: meQueryKey });
  setPreferences(queryClient, () => preferences);
}

function settleFailed(queryClient: QueryClient): void {
  if (pendingChanges(queryClient) > 1) return;
  const confirmed = confirmedPreferences.get(queryClient);
  confirmedPreferences.delete(queryClient);
  if (confirmed !== undefined) setPreferences(queryClient, () => confirmed);
  void queryClient.invalidateQueries({ queryKey: meQueryKey });
}

/** Saves instant preference changes; `change` shows the new value at once. */
export function usePreferenceChange() {
  const queryClient = useQueryClient();
  const mutation = useMutation<Preferences, ApiError, Partial<InstantPreferences>>({
    mutationKey: preferencesMutationKey,
    scope: preferencesScope,
    mutationFn: savePreferences,
    onSuccess: (preferences) => settleSaved(queryClient, preferences),
    onError: () => settleFailed(queryClient),
  });

  const change = (next: Partial<InstantPreferences>): void => {
    // The first change of a run remembers what the server confirmed before it.
    if (pendingChanges(queryClient) === 0) rememberShown(queryClient);
    void queryClient.cancelQueries({ queryKey: meQueryKey });
    setPreferences(queryClient, (preferences) => ({ ...preferences, ...next }));
    mutation.mutate(next);
  };

  return { change, error: mutation.error, isError: mutation.isError };
}

/** Saves form preferences; the page shows them once the server confirms them. */
export function usePreferenceSave(): UseMutationResult<Preferences, ApiError, Partial<FormPreferences>> {
  const queryClient = useQueryClient();
  return useMutation<Preferences, ApiError, Partial<FormPreferences>>({
    mutationKey: preferencesMutationKey,
    scope: preferencesScope,
    mutationFn: savePreferences,
    // Runs once this save counts as pending: alone, it starts a run.
    onMutate: () => {
      if (pendingChanges(queryClient) === 1) rememberShown(queryClient);
    },
    onSuccess: (preferences) => settleSaved(queryClient, preferences),
    onError: () => settleFailed(queryClient),
  });
}

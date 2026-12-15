import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api } from './api';
import { apiError } from './api-errors';
import type { PhotoUpload } from './photo-file';
import { type Me, meQueryKey, useMe } from './session';

// The profile writes of the signed-in user (photo upload and removal, display
// name) and what the page shows after them: the cached user and the photo
// version that makes every avatar load the photo again.

// Every write carries a JSON content type, because the API's write guard
// refuses anything else; hc adds it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

// The photo version of this page load: a new one after every photo change.
// The photo's address carries it, so a browser never shows an older copy.
let photoVersion = 0;
const photoVersionListeners = new Set<() => void>();

function subscribePhotoVersion(listener: () => void): () => void {
  photoVersionListeners.add(listener);
  return () => photoVersionListeners.delete(listener);
}

function advancePhotoVersion(): void {
  photoVersion += 1;
  for (const listener of photoVersionListeners) listener();
}

/** The photo version of this page load; a new one after every photo change. */
export function usePhotoVersion(): number {
  return useSyncExternalStore(
    subscribePhotoVersion,
    () => photoVersion,
    () => 0,
  );
}

/**
 * The signed-in user's photo address. It names the user and this page load's
 * photo version, so neither another user signed in later in this tab nor an
 * earlier photo of this user can come from the browser's image cache.
 */
export function usePhotoUrl(): string | undefined {
  const userId = useMe().data?.user.id;
  const version = usePhotoVersion();
  return userId === undefined ? undefined : `/api/profile/photo?u=${encodeURIComponent(userId)}&v=${version}`;
}

/** After a photo change: a new version, the cached user's `hasPhoto`, then a fresh read of the user. */
function photoChanged(queryClient: QueryClient, hasPhoto: boolean): void {
  advancePhotoVersion();
  queryClient.setQueryData<Me | null>(meQueryKey, (me) => me && { ...me, hasPhoto });
  void queryClient.invalidateQueries({ queryKey: meQueryKey });
}

/** Saves a new profile photo. */
export function usePhotoUpload() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (photo: PhotoUpload) => {
      const response = await api.api.profile.photo.$put({ json: { contentType: photo.contentType, data: photo.data } });
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => photoChanged(queryClient, true),
  });
}

/** Removes the profile photo; the initials show again. */
export function usePhotoRemoval() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const response = await api.api.profile.photo.$delete(undefined, jsonHeaders);
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => photoChanged(queryClient, false),
  });
}

/** Saves the display name; the cached user takes the server's answer. */
export function useDisplayNameSave() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (displayName: string) => {
      const response = await api.api.profile.$patch({ json: { displayName } });
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).user;
    },
    onSuccess: (user) => {
      // A read of the user that started before the save would answer the old name.
      void queryClient.cancelQueries({ queryKey: meQueryKey });
      queryClient.setQueryData<Me | null>(meQueryKey, (me) => me && { ...me, user: { ...me.user, ...user } });
    },
  });
}

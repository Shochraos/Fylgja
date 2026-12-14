import { useCallback, useSyncExternalStore } from 'react';

/**
 * Whether the viewport matches `query`, kept current as it changes. Read
 * synchronously on the first client render, so a layout never starts in the
 * wrong state; `false` on the server.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

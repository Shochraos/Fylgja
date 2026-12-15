import { useState } from 'react';
import { type EntryLocation, type StartPage, startPageRedirect } from '@/lib/start-page';

/**
 * The start page to replace the current location with, or `undefined`. It is
 * decided once, from the location the signed-in app first shows; after the app
 * has left `/`, it never redirects again, so the Dashboard link stays on `/`.
 */
export function useStartPageRedirect(location: EntryLocation, startPage: StartPage) {
  const [target, setTarget] = useState(() => startPageRedirect(location, startPage));
  if (target === null) return undefined;
  if (location.pathname !== '/') {
    // The redirect has landed (or the user moved on first): done for this load.
    setTarget(null);
    return undefined;
  }
  return target;
}

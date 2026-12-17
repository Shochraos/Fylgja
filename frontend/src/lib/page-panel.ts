import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useStoredViewOptions, type ViewPage } from './view-options';

// Whether a page's right panel is docked (from 1280 px). The dashboard and
// categories pages keep it as `panelOpen` in their stored view options, saved
// like any other option (`view-options.ts`); the forecast page keeps it for
// this session only. While a reset of the page runs, the toggle shows its
// choice at once and saves it once the reset has answered, into the options
// the reset left; when those could not be read, or the user moved to another
// page first, the choice is dropped unsaved.

export type PanelPage = ViewPage | 'forecast';

interface SessionPanel {
  readonly panelOpen: boolean;
}

export interface PanelOpen {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

// A page shows its panel until its options say otherwise.
const defaultOpen = true;

const sessionPanelKey = ['view-options', 'forecast'] as const;

function storedPageOf(page: PanelPage): ViewPage | null {
  return page === 'forecast' ? null : page;
}

export function usePanelOpen(page: PanelPage): PanelOpen {
  const queryClient = useQueryClient();
  // Both reads run on every page, so the hook order holds while the shell moves between pages.
  const stored = useStoredViewOptions(storedPageOf(page));
  const held = useHeldDuringReset(storedPageOf(page), stored);
  // The forecast entry lives only in this cache, which sign-out clears.
  const session = useQuery({
    queryKey: sessionPanelKey,
    queryFn: (): SessionPanel => ({ panelOpen: defaultOpen }),
    enabled: page === 'forecast',
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });

  if (page === 'forecast') {
    return {
      open: session.data?.panelOpen ?? defaultOpen,
      setOpen: (open) => queryClient.setQueryData<SessionPanel>(sessionPanelKey, { panelOpen: open }),
    };
  }
  return {
    open: held.open ?? stored.options?.panelOpen ?? defaultOpen,
    setOpen: (open) => (stored.resetting ? held.hold(open) : stored.change({ panelOpen: open })),
  };
}

interface HeldChoice {
  readonly page: ViewPage | null;
  readonly open: boolean;
}

/**
 * A toggle made while a reset of `page` runs, saved once the reset has
 * answered. The frame stays mounted across pages, so the choice keeps its page
 * and never reaches another one.
 */
function useHeldDuringReset(page: ViewPage | null, stored: ReturnType<typeof useStoredViewOptions>) {
  const [held, setHeld] = useState<HeldChoice | null>(null);
  const { resetting, options, change } = stored;
  const own = held !== null && held.page === page ? held.open : null;
  useEffect(() => {
    if (held === null || (own !== null && resetting)) return;
    setHeld(null);
    if (own !== null && options !== undefined && options.panelOpen !== own) change({ panelOpen: own });
  }, [held, own, resetting, options, change]);
  return { open: own, hold: (open: boolean) => setHeld({ page, open }) };
}

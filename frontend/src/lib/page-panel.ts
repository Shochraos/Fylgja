import { useEffect, useState } from 'react';
import { useStoredViewOptions, type ViewPage } from './view-options';

// Whether a page's right panel is docked (from 1280 px). The dashboard,
// categories and forecast pages keep it as `panelOpen` in their stored view
// options, saved like any other option (`view-options.ts`). While a reset of
// the page runs, the toggle shows its choice at once and saves it once the
// reset has answered, into the options the reset left; when those could not
// be read, or the user moved to another page first, the choice is dropped
// unsaved.

export type PanelPage = ViewPage;

export interface PanelOpen {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

// A page shows its panel until its options say otherwise.
const defaultOpen = true;

export function usePanelOpen(page: PanelPage): PanelOpen {
  // The same hooks on every page, so the hook order holds while the shell moves between pages.
  const stored = useStoredViewOptions(page);
  const held = useHeldDuringReset(page, stored);
  return {
    open: held.open ?? stored.options?.panelOpen ?? defaultOpen,
    setOpen: (open) => (stored.resetting ? held.hold(open) : stored.change({ panelOpen: open })),
  };
}

interface HeldChoice {
  readonly page: ViewPage;
  readonly open: boolean;
}

/**
 * A toggle made while a reset of `page` runs, saved once the reset has
 * answered. The frame stays mounted across pages, so the choice keeps its page
 * and never reaches another one.
 */
function useHeldDuringReset(page: ViewPage, stored: ReturnType<typeof useStoredViewOptions>) {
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

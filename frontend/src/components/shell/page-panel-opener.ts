import { createContext, useContext } from 'react';

// Lets page content open its page's settings panel, as the header's sliders
// button does: the docked panel shows, or the sheet opens. `PanelPageFrame`,
// which owns that state, provides it.

export const PagePanelOpener = createContext<(() => void) | null>(null);

/** Opens the page's settings panel; `null` on a page without one. */
export function usePagePanelOpener(): (() => void) | null {
  return useContext(PagePanelOpener);
}

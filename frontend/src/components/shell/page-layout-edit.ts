import { createContext, type RefObject, useContext, useEffect, useLayoutEffect, useRef } from 'react';

// Lets the page panel's "Edit layout" button start the page's edit mode. The
// edit state lives on the page; its card grid offers the start here while it
// shows, and `PanelPageFrame`, which renders the panel beside the page,
// provides the link (and closes the sheet first below 1280 px). A page whose
// grid does not show (first run, failure, loading, no forecast) offers
// nothing, so the button stays unavailable. When edit mode ends, the link puts
// the focus back where edit mode started: on the docked panel's button, or on
// the page heading while the panel is not docked and shown.

export interface LayoutEditEntry {
  /** Whether edit mode can start now: the options are read, no reset runs and the page is not editing already. */
  readonly available: boolean;
  readonly start: () => void;
}

interface PageLayoutEditLink {
  /** What the page offers; `null` while it offers nothing. */
  readonly entry: LayoutEditEntry | null;
  readonly offer: (entry: LayoutEditEntry | null) => void;
  /** The panel's Edit layout button, while it shows. */
  readonly button: RefObject<HTMLButtonElement | null>;
  /** Focuses the docked panel's Edit layout button, or the page heading. */
  readonly returnFocus: () => void;
}

export const PageLayoutEdit = createContext<PageLayoutEditLink | null>(null);

/** The page's offer for the panel's button; `null` while the page offers none. */
export function useLayoutEditEntry(): LayoutEditEntry | null {
  return useContext(PageLayoutEdit)?.entry ?? null;
}

/** Where the panel's Edit layout button registers itself; `undefined` outside a page with a panel. */
export function useLayoutEditButton(): RefObject<HTMLButtonElement | null> | undefined {
  return useContext(PageLayoutEdit)?.button;
}

/** Puts the focus back once edit mode ends; `null` outside a page with a panel. */
export function useLayoutEditReturnFocus(): (() => void) | null {
  return useContext(PageLayoutEdit)?.returnFocus ?? null;
}

/** Offers the page's edit mode to the panel while the calling component is mounted. */
export function useOfferLayoutEdit(offered: boolean, available: boolean, start: () => void): void {
  const offer = useContext(PageLayoutEdit)?.offer;
  const latest = useRef(start);
  useLayoutEffect(() => {
    latest.current = start;
  });
  useEffect(() => {
    if (offer === undefined || !offered) return;
    offer({ available, start: () => latest.current() });
    return () => offer(null);
  }, [offer, offered, available]);
}

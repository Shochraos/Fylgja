import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useLayoutEditReturnFocus } from '@/components/shell/page-layout-edit';
import { controlSelector, type FocusTarget } from './card-edit';

// Where the focus goes in the card grid's edit mode: back to the control that
// made an edit once the grid has re-rendered, and out of the grid when edit
// mode ends.

/** Where the focus goes when its target has gone: to Add card, which can bring a deleted card back, else to Done, which always shows. */
const fallbacks: readonly FocusTarget[] = [
  { card: null, control: 'add' },
  { card: null, control: 'done' },
];

/** Focuses the control `target` inside `frame`, or the first fallback that shows. */
function focusIn(frame: HTMLElement | null, target: FocusTarget): void {
  if (frame === null) return;
  for (const candidate of [target, ...fallbacks]) {
    const element = frame.querySelector<HTMLElement>(controlSelector(candidate));
    if (element === null) continue;
    if (element !== document.activeElement) element.focus();
    return;
  }
}

export interface GridFocus {
  /** The grid's frame, inside which the controls are found. */
  readonly frame: RefObject<HTMLDivElement | null>;
  /** Keeps the focus on `target` once the grid has re-rendered after an edit. */
  readonly keep: (target: FocusTarget) => void;
  /** Focuses `target` now, or a button of the toolbar when it has gone. */
  readonly focus: (target: FocusTarget) => void;
}

export function useGridFocus(editing: boolean): GridFocus {
  const frame = useRef<HTMLDivElement | null>(null);
  const pendingFocus = useRef<FocusTarget | null>(null);

  // After an edit, the control that made it keeps the focus, even when the grid moved its card in the page.
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (target !== null) focusIn(frame.current, target);
  });

  // Leaving edit mode removes the control that had the focus. It goes back where edit mode started: to the docked
  // panel's Edit layout button, else to the page heading; outside a page with a panel the grid takes it.
  const returnFocus = useLayoutEditReturnFocus();
  const wasEditing = useRef(editing);
  useEffect(() => {
    const left = wasEditing.current && !editing;
    wasEditing.current = editing;
    const element = frame.current;
    const active = document.activeElement;
    if (!left || element === null || (active !== null && active !== document.body && active.isConnected)) return;
    if (returnFocus !== null) {
      returnFocus();
      return;
    }
    element.setAttribute('tabindex', '-1');
    element.addEventListener('blur', () => element.removeAttribute('tabindex'), { once: true });
    element.focus({ preventScroll: true });
  }, [editing, returnFocus]);

  const keep = useCallback((target: FocusTarget) => {
    pendingFocus.current = target;
  }, []);
  const focus = useCallback((target: FocusTarget) => focusIn(frame.current, target), []);
  return { frame, keep, focus };
}

import { type RefObject, useEffect, useRef } from 'react';
import { closeShownToast } from '@/lib/toast';

// Escape in a dialog that is not modal. Radix gives the key to the layer that
// opened last, so a toast would take it from the dialog below, and a dialog from
// a toast that was there first. Here the part that has the focus takes it. A
// picker that the dialog opened stands outside its content and keeps Radix's rule.

/** Listens while `open`. `content` is the dialog's own element. */
export function useEscapeByFocus(open: boolean, content: RefObject<HTMLElement | null>, close: () => void): void {
  const closeLatest = useRef(close);
  useEffect(() => {
    closeLatest.current = close;
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // An Escape during an input method's composition belongs to the input method.
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      if (!(event.target instanceof Element)) return;
      const toasts = event.target.closest<HTMLElement>('[data-slot="toast-viewport"]');
      if (content.current?.contains(event.target)) closeLatest.current();
      else if (toasts !== null && closeShownToast()) toasts.focus();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    // On the window, before Radix, which listens on the document.
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [open, content]);
}

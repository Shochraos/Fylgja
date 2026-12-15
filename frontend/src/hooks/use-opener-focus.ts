import { useContext, useRef } from 'react';
import { FocusReturnContext } from './focus-return';

type AutoFocusHandler = (event: Event) => void;

interface AutoFocusHandlers {
  readonly onOpenAutoFocus?: AutoFocusHandler | undefined;
  readonly onCloseAutoFocus?: AutoFocusHandler | undefined;
}

/**
 * Focus handlers for a Radix dialog's content that return focus on close to
 * whatever had it when the dialog opened. Radix returns focus only to its own
 * trigger, and the app opens dialogs from menu items and buttons outside the
 * dialog's root. When that element is gone or was the page body, focus goes
 * to the section's fallback (`FocusReturnContext`). A caller's own close
 * handler runs first; one that prevents the default keeps its choice.
 */
export function useOpenerFocus({ onOpenAutoFocus, onCloseAutoFocus }: AutoFocusHandlers): {
  readonly onOpenAutoFocus: AutoFocusHandler;
  readonly onCloseAutoFocus: AutoFocusHandler;
} {
  const opener = useRef<HTMLElement | null>(null);
  const focusFallback = useContext(FocusReturnContext);
  return {
    onOpenAutoFocus: (event) => {
      // Focus has not moved into the dialog yet: this is the element that opened it.
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      const target = opener.current;
      if (target?.isConnected && target !== document.body) {
        event.preventDefault();
        target.focus();
        return;
      }
      if (focusFallback === undefined) return;
      event.preventDefault();
      focusFallback();
    },
  };
}

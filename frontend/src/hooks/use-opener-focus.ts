import { useRef } from 'react';

type AutoFocusHandler = (event: Event) => void;

interface AutoFocusHandlers {
  readonly onOpenAutoFocus?: AutoFocusHandler | undefined;
  readonly onCloseAutoFocus?: AutoFocusHandler | undefined;
}

/**
 * Focus handlers for a Radix dialog's content that return focus on close to
 * whatever had it when the dialog opened. Radix returns focus only to its own
 * trigger, and the app opens dialogs from menu items and buttons outside the
 * dialog's root. A caller's own close handler runs first; one that prevents
 * the default keeps its choice.
 */
export function useOpenerFocus({ onOpenAutoFocus, onCloseAutoFocus }: AutoFocusHandlers): {
  readonly onOpenAutoFocus: AutoFocusHandler;
  readonly onCloseAutoFocus: AutoFocusHandler;
} {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event) => {
      // Focus has not moved into the dialog yet: this is the element that opened it.
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented || !opener.current?.isConnected) return;
      event.preventDefault();
      opener.current.focus();
    },
  };
}

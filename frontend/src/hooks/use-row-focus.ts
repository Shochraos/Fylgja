import { type RefObject, useLayoutEffect, useRef } from 'react';

// Keeps the focus in a card that lists bookings. A write on a row takes away
// the control that started it, and the row too when it leaves the list. The
// focus then moves to the same row's control, else to that of the row that
// took its place or the nearest one, else to the card's heading. Once the
// write and the reads after it have ended, a row that goes moves no focus. A
// row's control carries the booking's ID as `data-booking`.

interface Followed {
  readonly booking: string;
  readonly index: number;
  readonly control: Element;
}

/** Whether the focused element went away. */
function focusDropped(): boolean {
  return document.activeElement === null || document.activeElement === document.body;
}

/** `listed` holds the bookings in the order of the list; `undefined` while the list waits for its rows. */
export function useRowFocus(heading: RefObject<HTMLElement | null>, listed: readonly string[] | undefined) {
  const followed = useRef<Followed | null>(null);

  /** The row's control that shows at this width. */
  const controlOf = (booking: string): HTMLElement | undefined => {
    const controls = heading.current?.closest('section')?.querySelectorAll<HTMLElement>(`[data-booking="${CSS.escape(booking)}"]`);
    return [...(controls ?? [])].find((control) => control.checkVisibility());
  };
  const focusNearest = (bookings: readonly string[]) => {
    for (const booking of bookings) {
      const control = controlOf(booking);
      if (control !== undefined) return control.focus();
    }
    heading.current?.focus();
  };
  /** Focuses the booking's control, else that of the row at `index`, where the booking stood, or of the nearest one. */
  const focusAround = (booking: string, index: number) =>
    focusNearest([booking, ...(listed ?? []).slice(index), ...(listed ?? []).slice(0, index).reverse()]);

  useLayoutEffect(() => {
    const from = followed.current;
    if (from === null || listed === undefined || from.control.isConnected) return;
    followed.current = null;
    if (focusDropped()) focusAround(from.booking, from.index);
  });

  return {
    /**
     * Call when a write on the row starts, with the promise that ends after the write and its reads: the focus follows once
     * they have taken the row's control away.
     */
    follow: (booking: string, write: Promise<unknown>) => {
      const focused = document.activeElement;
      const inCard = heading.current?.closest('section')?.contains(focused) ?? false;
      const control = inCard && focused !== null ? focused : controlOf(booking);
      const from = control === undefined ? null : { booking, index: listed?.indexOf(booking) ?? 0, control };
      followed.current = from;
      // React Query tells the page about a read in a task of its own, which comes before this one. A control that has gone
      // by then keeps the row followed until the list has its rows again.
      const release = () => {
        if (followed.current === from && from?.control.isConnected) followed.current = null;
      };
      void write.then(() => setTimeout(release));
    },
    /** Focuses the first booking's control, or the heading when that row is not listed. */
    focusFirst: ([first]: readonly string[]) => focusNearest(first === undefined ? [] : [first]),
    focusAround,
  };
}

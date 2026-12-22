import { type RefObject, useEffect } from 'react';

const userInput = ['pointerdown', 'wheel', 'touchstart', 'keydown'] as const;

/**
 * While `arriving`, moves the focus to `heading` and scrolls it into view as soon as the page shows it, for a visit that
 * asked for its section. The cards above it still grow while they load, so it follows the page's height until the user
 * does something.
 */
export function useArrival(heading: RefObject<HTMLElement | null>, arriving: boolean): void {
  useEffect(() => {
    const element = heading.current;
    const page = element?.closest('main') ?? null;
    if (!arriving || element === null || page === null) return;
    let frame = 0;
    const arrive = () => {
      window.cancelAnimationFrame(frame);
      // The card grid hides its cards until it has placed them, and a hidden element takes no focus.
      if (!element.checkVisibility({ visibilityProperty: true })) {
        frame = window.requestAnimationFrame(arrive);
        return;
      }
      element.focus({ preventScroll: true });
      element.scrollIntoView({ block: 'start' });
    };
    const observer = new ResizeObserver(arrive);
    observer.observe(page);
    const stop = () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      for (const type of userInput) window.removeEventListener(type, stop, { capture: true });
    };
    for (const type of userInput) window.addEventListener(type, stop, { capture: true, passive: true });
    return stop;
  }, [heading, arriving]);
}

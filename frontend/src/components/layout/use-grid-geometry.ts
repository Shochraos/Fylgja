import { type RefObject, useLayoutEffect, useRef, useState } from 'react';

// The card grid's geometry, read from the page's own CSS so the grid follows
// the same container breakpoints as the cards: a probe element inside the grid's
// box is as wide as the card gap (`w-6`, `@xl/main:w-8`) and one pixel high from
// 48rem of `main` content width (`@3xl/main`), where the wide grid starts.

export interface GridGeometry {
  /** The grid's content width in pixels. */
  readonly width: number;
  /** The gap between cards in pixels. */
  readonly gap: number;
  /** Whether `main` is wide enough for the ten-column grid. */
  readonly wide: boolean;
}

/** The probe's classes: width = the card gap, height 1 px from the wide breakpoint. */
export const gridProbeClassName = 'pointer-events-none invisible absolute top-0 left-0 h-0 w-6 @xl/main:w-8 @3xl/main:h-px';

function measure(container: HTMLElement, probe: HTMLElement): GridGeometry {
  const box = probe.getBoundingClientRect();
  return { width: container.getBoundingClientRect().width, gap: box.width, wide: box.height > 0 };
}

function sameGeometry(a: GridGeometry | null, b: GridGeometry): boolean {
  return a !== null && a.width === b.width && a.gap === b.gap && a.wide === b.wide;
}

/**
 * The geometry of the element `containerRef` points to, with `probeRef` inside it; `null` until measured. The first
 * measurement runs before the browser paints, so the grid never shows at a guessed width.
 */
export function useGridGeometry(): {
  readonly geometry: GridGeometry | null;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly probeRef: RefObject<HTMLDivElement | null>;
} {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const probeRef = useRef<HTMLDivElement | null>(null);
  const [geometry, setGeometry] = useState<GridGeometry | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const probe = probeRef.current;
    if (container === null || probe === null) return;
    const update = () => {
      const next = measure(container, probe);
      setGeometry((current) => (sameGeometry(current, next) ? current : next));
    };
    update();
    // The probe follows `main`'s width breakpoints; the container follows every width change.
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(probe);
    return () => observer.disconnect();
  }, []);

  return { geometry, containerRef, probeRef };
}

import { type RefObject, useCallback, useState } from 'react';
import { flushSync } from 'react-dom';
import { contentRows } from './content-rows';

// How many rows a card of a set height would need to show everything. The card
// renders once as if it followed its content, because at a set height it may
// show a shorter form, and goes back before the browser paints.

export interface ContentRowsControl {
  /** The card that renders without its height right now, for the measurement; `null` at any other time. */
  readonly measuring: string | null;
  /** The rows that card `id` needs; `null` when the grid does not show it. Call it from an event handler: it renders at once. */
  readonly rowsForContent: (id: string) => number | null;
}

/** `container` is the element around the grid items, `row` the height of a row. */
export function useContentRows(container: RefObject<HTMLElement | null>, row: number): ContentRowsControl {
  const [measuring, setMeasuring] = useState<string | null>(null);
  const rowsForContent = useCallback(
    (id: string) => {
      const item = container.current?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(id)}"]`) ?? null;
      if (item === null) return null;
      const scroll = item.querySelector('[data-card-scroll]');
      const scrolled = scroll?.scrollTop ?? 0;
      flushSync(() => setMeasuring(id));
      const rows = contentRows(item, row);
      flushSync(() => setMeasuring(null));
      if (scroll !== null) scroll.scrollTop = scrolled;
      return rows;
    },
    [container, row],
  );
  return { measuring, rowsForContent };
}

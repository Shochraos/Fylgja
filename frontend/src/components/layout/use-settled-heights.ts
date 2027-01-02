import { type RefObject, useLayoutEffect } from 'react';
import { cardTypeInfo, gridColumns } from '@/lib/card-layout/card-types';
import type { LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { contentRows } from './content-rows';
import type { GridGeometry } from './use-grid-geometry';

// Editing on the wide grid starts with every card at the height it has. A card
// that followed its content takes the rows that hold it, before the browser
// paints, so that from then on a new width leaves its height alone.

interface SettledHeightsOptions {
  /** The element around the grid items. */
  readonly container: RefObject<HTMLElement | null>;
  /** The cards that need a height: those of the wide grid while it is edited, else none. */
  readonly cards: readonly LayoutCard[];
  readonly geometry: GridGeometry | null;
  /** Called with the rows of the cards without a height, once each stands at its width. */
  readonly onMeasured: (rows: ReadonlyMap<string, number>) => void;
}

/** The pixels a card of `w` columns is wide. */
function widthOf(w: number, { width, gap }: GridGeometry): number {
  return (w * (width - (gridColumns - 1) * gap)) / gridColumns + (w - 1) * gap;
}

/**
 * The rows of the card in `item`; one that still loads takes at least the height of a new card, not its skeleton's. A
 * card that is busy without a skeleton shows its previous figures, so it counts as it stands.
 */
function rowsOf(item: HTMLElement, type: string, row: number): number {
  const rows = contentRows(item, row);
  const loading = item.querySelector('[role="status"][aria-busy="true"]') !== null;
  return loading ? Math.max(rows, cardTypeInfo(type)?.rows.default ?? rows) : rows;
}

/** The rows of `cards`, which have no height yet; `null` while one of them does not stand at its width. */
function measuredRows(container: HTMLElement, cards: readonly LayoutCard[], geometry: GridGeometry): ReadonlyMap<string, number> | null {
  const rows = new Map<string, number>();
  for (const { id, type, w } of cards) {
    const item = container.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(id)}"]`);
    if (item === null || Math.abs(item.getBoundingClientRect().width - widthOf(w, geometry)) > 1) return null;
    rows.set(id, rowsOf(item, type, geometry.gap));
  }
  return rows;
}

export function useSettledHeights({ container, cards, geometry, onMeasured }: SettledHeightsOptions): void {
  useLayoutEffect(() => {
    const element = container.current;
    const lacking = cards.filter(({ h }) => h === undefined);
    if (geometry === null || element === null || lacking.length === 0) return;
    const rows = measuredRows(element, lacking, geometry);
    if (rows !== null) {
      onMeasured(rows);
      return;
    }
    // The grid has just turned wide, and its cards still glide to their new widths.
    const observer = new ResizeObserver(() => {
      const arrived = measuredRows(element, lacking, geometry);
      if (arrived === null) return;
      observer.disconnect();
      onMeasured(arrived);
    });
    for (const item of element.querySelectorAll('[data-card-id]')) observer.observe(item);
    return () => observer.disconnect();
  });
}

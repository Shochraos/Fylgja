import { type Layout, type LayoutItem, verticalCompactor } from 'react-grid-layout/core';
import type { LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { gridColumns } from './card-types';

// A stored card's `y` is a row slot, its rank in top-to-bottom order, because
// card heights depend on content and change per user and day. The grid renders
// slots with the measured heights and vertical compaction; on Done the rendered
// positions turn back into slots. Rendering the slots again reproduces the
// arrangement the user saw.

/** Grid items of `cards`: each card's measured height (1 while unknown) at its row slot, compacted upwards. */
export function toGridItems(cards: readonly LayoutCard[], heights: ReadonlyMap<string, number>): Layout {
  return compacted(cards, heights);
}

/**
 * The cards in reading order with the rendered columns and widths of `items` and row slots numbered by distinct top
 * edge. Cards the grid did not render are left out.
 */
export function toSlots(items: Layout, cards: readonly LayoutCard[]): LayoutCard[] {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const placed = items
    .flatMap((item) => {
      const card = byId.get(item.i);
      return card === undefined ? [] : [{ item, card }];
    })
    .sort((a, b) => a.item.y - b.item.y || a.item.x - b.item.x);
  let slot = -1;
  let top: number | undefined;
  return placed.map(({ item, card }) => {
    if (item.y !== top) {
      slot += 1;
      top = item.y;
    }
    return { ...card, x: item.x, y: slot, w: item.w };
  });
}

/**
 * `cards` with every card one row high, compacted and numbered again: the canonical slots after an edit. The card
 * `pinned`, when given, keeps its place and the cards it overlaps make room below it.
 */
export function compactSlots(cards: readonly LayoutCard[], pinned?: string): LayoutCard[] {
  const placed = compacted(cards, new Map(), pinned);
  return toSlots(pinned === undefined ? placed : compacted(toSlots(placed, cards), new Map()), cards);
}

/** Whether two cards share a row slot and a column. */
export function overlapping(cards: readonly LayoutCard[]): boolean {
  return cards.some((a, index) => cards.slice(index + 1).some((b) => a.y === b.y && a.x < b.x + b.w && b.x < a.x + a.w));
}

function compacted(cards: readonly LayoutCard[], heights: ReadonlyMap<string, number>, pinned?: string): Layout {
  const items = cards.map(
    (card): LayoutItem => ({ i: card.id, x: card.x, y: card.y, w: card.w, h: heights.get(card.id) ?? 1, static: card.id === pinned }),
  );
  return verticalCompactor.compact(items, gridColumns);
}

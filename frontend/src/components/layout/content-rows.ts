import { rowsHolding } from './grid-rows';

// How many rows a card's content needs, read from its grid item. A card of a
// set height is measured as if it followed its content; everything goes back
// before the browser paints.

/** The grid item's attribute that gives its card a set height; the `set-height` variant in app.css follows it. */
export const setHeightAttribute = 'data-set-height';

const cardScrollSelector = '[data-card-scroll]';

/** The rows that hold what the card in `item` shows, without a scrollbar. */
export function contentRows(item: HTMLElement, row: number): number {
  const frame = item.firstElementChild;
  if (frame === null) return 0;
  const set = item.hasAttribute(setHeightAttribute);
  const scroll = item.querySelector(cardScrollSelector);
  const scrolled = scroll?.scrollTop ?? 0;
  item.removeAttribute(setHeightAttribute);
  const { height } = frame.getBoundingClientRect();
  if (set) {
    item.setAttribute(setHeightAttribute, '');
    if (scroll !== null) scroll.scrollTop = scrolled;
  }
  return rowsHolding(height, row);
}

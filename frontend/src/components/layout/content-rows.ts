import { rowsHolding } from './grid-rows';

/** The grid item's attribute that gives its card a set height; the `set-height` variant in app.css follows it. */
export const setHeightAttribute = 'data-set-height';

/** The rows that hold what the card in `item` shows. The card follows its content now, so it is as high as that. */
export function contentRows(item: HTMLElement, row: number): number {
  const frame = item.firstElementChild;
  return frame === null ? 0 : rowsHolding(frame.getBoundingClientRect().height, row);
}

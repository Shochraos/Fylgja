import type { LayoutConstraint } from 'react-grid-layout/core';

// The rows of the wide grid. A row is as high as the gap between cards, and a
// card of `h` rows takes `h + 1` of them: its own and the gap. Two cards on top
// of each other therefore end level with one beside them whose rows are theirs
// and one more. The grid itself counts in pixels, because a card without a
// height is as high as its content.

/** The pixels a card of `rows` rows takes on the grid, its gap included. */
export function spanOfRows(rows: number, row: number): number {
  return (rows + 1) * row;
}

/** The fewest rows that hold a card of `span` pixels, its gap included. */
export function rowsHolding(span: number, row: number): number {
  // Half a pixel of tolerance, so a fraction from layout rounding does not cost a row.
  return Math.ceil((span - 0.5) / row) - 1;
}

/** The rows of a card that takes `span` pixels on the grid, to the nearest row. */
export function rowsOfSpan(span: number, row: number): number {
  return Math.round(span / row) - 1;
}

/** Holds a drag of the bottom edge to whole rows. */
export function wholeRows(row: number): LayoutConstraint {
  return {
    name: 'wholeRows',
    constrainSize: (_item, w, h, handle) => ({ w, h: handle.includes('s') ? Math.round(h / row) * row : h }),
  };
}

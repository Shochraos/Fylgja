import type { Layout } from 'react-grid-layout';
import { cardName, gridColumns } from '@/lib/card-layout/card-types';
import { type LayoutEdit, type NameOf, setHeight } from '@/lib/card-layout/layout-edits';
import { toSlots } from '@/lib/card-layout/slots';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { rowsOfSpan } from './grid-rows';

// The grid's drags as edits of the draft, and the one-column order they keep
// complete.

export const defaultNameOf: NameOf = (card) => cardName(card);

/** `narrow` with exactly the ids of `cards`, each once: unknown and repeated ids dropped, missing ones at the end. */
export function narrowOf(cards: readonly LayoutCard[], narrow: readonly string[]): string[] {
  const ids = new Set(cards.map((card) => card.id));
  const kept = new Set(narrow.filter((id) => ids.has(id)));
  return [...kept, ...[...ids].filter((id) => !kept.has(id))];
}

/** A drag on the wide grid as an edit: the cards in the slots the drop left them in. */
export function droppedEdit(items: Layout, id: string, nameOf: NameOf): (draft: CardLayout) => LayoutEdit {
  return (draft) => {
    const cards = toSlots(items, draft.cards);
    const placed = cards.find((card) => card.id === id);
    if (placed === undefined) return { layout: draft, announcement: null };
    return {
      layout: { cards, narrow: narrowOf(cards, draft.narrow) },
      announcement: `${nameOf(placed)} moved to row ${placed.y + 1}, column ${placed.x + 1}.`,
    };
  };
}

/** A drag on one column as an edit: the one-column order the drop left; the wide grid stays as it is. */
export function reorderedEdit(items: Layout, id: string, nameOf: NameOf): (draft: CardLayout) => LayoutEdit {
  return (draft) => {
    const order = [...items].sort((a, b) => a.y - b.y).map((item) => item.i);
    const narrow = narrowOf(draft.cards, [...order, ...draft.narrow]);
    const card = draft.cards.find((item) => item.id === id);
    if (card === undefined || narrow.every((item, index) => item === draft.narrow[index])) return { layout: draft, announcement: null };
    return {
      layout: { cards: draft.cards, narrow },
      announcement: `${nameOf(card)} moved to position ${narrow.indexOf(id) + 1} of ${narrow.length}.`,
    };
  };
}

/** A width drag as an edit: the cards in the slots the new width left them in, each as high as before. */
export function widthEdit(items: Layout, id: string, nameOf: NameOf): (draft: CardLayout) => LayoutEdit {
  return (draft) => {
    const cards = toSlots(items, draft.cards);
    const resized = cards.find((card) => card.id === id);
    if (resized === undefined) return { layout: draft, announcement: null };
    return {
      layout: { cards, narrow: narrowOf(cards, draft.narrow) },
      announcement: `${nameOf(resized)} is ${resized.w} of ${gridColumns} columns wide.`,
    };
  };
}

/** A height drag as an edit: the dragged card's new rows and the slots it left the cards in; `row` is the height of a row. */
export function heightEdit(items: Layout, id: string, row: number, nameOf: NameOf): (draft: CardLayout) => LayoutEdit {
  return (draft) => {
    const dragged = items.find((item) => item.i === id);
    if (dragged === undefined) return { layout: draft, announcement: null };
    const cards = toSlots(items, draft.cards);
    return setHeight({ cards, narrow: narrowOf(cards, draft.narrow) }, id, rowsOfSpan(dragged.h, row), nameOf);
  };
}

import { createContext, useContext } from 'react';
import type { LayoutEdit, NameOf } from '@/lib/card-layout/layout-edits';
import type { BoundType, CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';

// What the edit controls of the card grid share: the cards being edited, their
// names and the way an edit reaches the draft. The resize handles need it as a
// context, because react-grid-layout renders them from one grid-wide component.

/** A control that should hold the focus after an edit re-renders the grid. */
export interface FocusTarget {
  /** The card whose control it is; `null` for the toolbar. */
  readonly card: string | null;
  readonly control: 'move' | 'menu' | 'width' | 'height' | 'add' | 'done';
}

/** Points a bound card at another item. */
export interface ChangeItem {
  /** Whether an item of `type` the page offers has no card yet; otherwise there is nothing to change to. */
  readonly available: (type: BoundType) => boolean;
  /** Opens the item picker for the card `id` of `type`. */
  readonly open: (id: string, type: BoundType) => void;
}

export interface CardEditing {
  /** The cards on the grid by id, as the draft holds them. */
  readonly cards: ReadonlyMap<string, LayoutCard>;
  readonly nameOf: NameOf;
  /** Whether the grid shows one column: only Up and Down move a card there, and nothing resizes. */
  readonly narrow: boolean;
  /** Applies `edit` to the draft and, when given, keeps the focus on `focus` once the grid has re-rendered. */
  readonly onEdit: (edit: (draft: CardLayout) => LayoutEdit, focus: FocusTarget | null) => void;
  /** Focuses `target` now, or a button of the toolbar when it has gone. */
  readonly focus: (target: FocusTarget) => void;
  readonly changeItem: ChangeItem;
  /** The rows that hold all that card `id` can show; `null` when the grid does not show it. Only for event handlers. */
  readonly rowsForContent: (id: string) => number | null;
}

export const CardEditContext = createContext<CardEditing | null>(null);

export function useCardEditing(): CardEditing | null {
  return useContext(CardEditContext);
}

/** The selector of a control inside the grid's frame. */
export function controlSelector({ card, control }: FocusTarget): string {
  const inCard = card === null ? '' : `[data-card-id="${CSS.escape(card)}"] `;
  return `${inCard}[data-layout-control="${control}"]`;
}

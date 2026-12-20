import { GripVerticalIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { type Direction, moveCard, moveNarrow } from '@/lib/card-layout/layout-edits';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { CardMenu } from './CardMenu';
import { useCardEditing } from './card-edit';

// A card's controls in edit mode: a dashed frame that marks the card as
// movable, and a bar above the card with its name, the move handle (drag the
// bar, or use the arrow keys on the grip) and the card menu (every edit by
// single taps). The bar stands in the flow above the card's inert content, one
// touch target high on every card, so it hides no part of the card and the
// bars of cards side by side line up. The resize handle (`ResizeHandle.tsx`)
// starts below the bar, so keep the two heights together.

const arrowDirections: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

interface CardEditControlsProps {
  readonly card: LayoutCard;
  /** The layout being edited, which decides the entries that cannot apply. */
  readonly draft: CardLayout;
}

export function CardEditControls({ card, draft }: CardEditControlsProps) {
  const editing = useCardEditing();
  if (editing === null) return null;
  const name = editing.nameOf(card);
  const { onEdit, narrow } = editing;

  const onMoveKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const direction = arrowDirections[event.key];
    if (direction === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (narrow) {
      if (direction === 'up' || direction === 'down') {
        onEdit((layout) => moveNarrow(layout, card.id, direction, editing.nameOf), { card: card.id, control: 'move' });
      }
      return;
    }
    onEdit((layout) => moveCard(layout, card.id, direction, editing.nameOf), { card: card.id, control: 'move' });
  };

  return (
    <>
      {/* The grid starts a drag only from an element marked as the move handle, and never from the menu button. */}
      <div
        data-move-handle=""
        className="flex h-11 cursor-grab touch-none items-center gap-1 px-1.5 active:cursor-grabbing pointer-coarse:h-12"
      >
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${name}`} data-layout-control="move" onKeyDown={onMoveKey}>
          <GripVerticalIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
        <CardMenu card={card} draft={draft} name={name} editing={editing} />
      </div>
      <div
        aria-hidden="true"
        data-card-frame=""
        className="pointer-events-none absolute inset-0 z-10 rounded-xl border-2 border-dashed border-primary/50"
      />
    </>
  );
}

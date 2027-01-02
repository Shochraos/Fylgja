import { GripVerticalIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { FullText } from '@/components/FullText';
import { Button } from '@/components/ui/button';
import { type Direction, moveCard, moveNarrow } from '@/lib/card-layout/layout-edits';
import { cn } from '@/lib/utils';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { CardMenu } from './CardMenu';
import { useCardEditing } from './card-edit';

// A card's controls in edit mode: a dashed frame that marks the card as
// movable, and a bar above the card with its name, the move handle (drag the
// grip, or use the arrow keys on it) and the card menu (every edit by single
// taps). Only the grip drags and blocks touch scrolling, so a swipe that
// starts elsewhere on the bar scrolls the page. The bar stands above the card,
// so it hides no part of it. On the wide grid it takes the row that is the gap
// above the card outside edit mode (`h-8`, as high as `gap-8`), so cards that
// line up while editing still do after Done; under a coarse pointer its buttons
// reach down over the card, whose content is inert. On one column it is one
// touch target high. The width handle (`ResizeHandle.tsx`) starts below the bar
// of the wide grid, so keep the two heights together.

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
      <div className={cn('flex shrink-0 gap-1 px-1.5', narrow ? 'h-11 items-center pointer-coarse:h-12' : 'relative z-20 h-8 items-start')}>
        {/* The grid starts a drag only from the element marked as the move handle. */}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Move ${name}`}
          data-layout-control="move"
          data-move-handle=""
          className="cursor-grab touch-none active:cursor-grabbing"
          onKeyDown={onMoveKey}
        >
          <GripVerticalIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
        <FullText className={cn('flex-1 text-sm font-medium', !narrow && 'leading-8')}>{name}</FullText>
        <CardMenu card={card} draft={draft} name={name} editing={editing} />
      </div>
      {/* Round the bar and its card, so the bar belongs to the card below it; on the wide grid a hair below the card above. */}
      <div
        aria-hidden="true"
        data-card-frame=""
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-0 z-10 rounded-xl border-2 border-dashed border-primary/50',
          narrow ? 'top-0' : 'top-1',
        )}
      />
    </>
  );
}

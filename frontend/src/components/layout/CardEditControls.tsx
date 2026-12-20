import { GripVerticalIcon } from 'lucide-react';
import { type KeyboardEvent, type RefObject, useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { type Direction, moveCard, moveNarrow } from '@/lib/card-layout/layout-edits';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { CardMenu } from './CardMenu';
import { useCardEditing } from './card-edit';

// A card's controls in edit mode: a dashed frame that marks the card as
// movable, and a bar over the card's header row with its name, the move handle
// (drag the bar, or use the arrow keys on the grip) and the card menu (every
// edit by single taps). The bar covers the whole header row, so no header
// control shows half hidden under it; the content is inert meanwhile.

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

/** The bar's least height, and how far it reaches past the bottom of the card's own header into the gap below it. */
const barMinHeight = 48;
const barOverhang = 8;

/**
 * Keeps `bar` as tall as the first row of the card it stands in (its header, or the row of controls a card without one
 * starts with), so it covers every control there whole.
 */
function useHeaderHeight(bar: RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const element = bar.current;
    const card = element?.parentElement ?? null;
    if (element === null || card === null) return;
    const header = card.querySelector('[data-slot="card"]')?.firstElementChild ?? null;
    const update = () => {
      const bottom = header === null ? 0 : header.getBoundingClientRect().bottom - card.getBoundingClientRect().top;
      // Through the CSSOM, which the page's style policy admits; the height depends on each card's first row.
      element.style.height = `${Math.max(barMinHeight, Math.ceil(bottom) + barOverhang)}px`;
    };
    update();
    if (header === null) return;
    const observer = new ResizeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
  }, [bar]);
}

export function CardEditControls({ card, draft }: CardEditControlsProps) {
  const editing = useCardEditing();
  const bar = useRef<HTMLDivElement | null>(null);
  useHeaderHeight(bar);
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
        ref={bar}
        data-move-handle=""
        className="absolute inset-x-0 top-0 z-10 flex h-12 cursor-grab touch-none items-center gap-1 rounded-t-xl border-b bg-card px-1.5 active:cursor-grabbing"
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

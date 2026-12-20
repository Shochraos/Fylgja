import { GripVerticalIcon } from 'lucide-react';
import { type HTMLAttributes, type KeyboardEvent, type Ref, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { cardTypeInfo, gridColumns, stepName } from '@/lib/card-layout/card-types';
import { resizeCard, stepCard } from '@/lib/card-layout/layout-edits';
import { useCardEditing } from './card-edit';

// The one resize handle of a card on the wide grid, on its right edge.
// react-grid-layout renders it for every card from one grid-wide component and
// drives the drag through its own listeners on the root element; the handle
// finds its card from the grid item around it. Left and Right change the width
// by a column, Up and Down the size step: a step changes how much a card shows,
// not a free height, so there is no bottom handle.

interface ResizeHandleProps extends HTMLAttributes<HTMLDivElement> {
  /** react-resizable's ref, through which it reads the handle's element. */
  readonly handleRef: Ref<HTMLElement>;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref !== null && ref !== undefined) (ref as { current: T | null }).current = value;
}

export function ResizeHandle({ handleRef, ...drag }: ResizeHandleProps) {
  const editing = useCardEditing();
  const element = useRef<HTMLDivElement | null>(null);
  const [cardId, setCardId] = useState<string | null>(null);
  const setElement = useCallback(
    (node: HTMLDivElement | null) => {
      element.current = node;
      assignRef(handleRef, node);
    },
    [handleRef],
  );
  useLayoutEffect(() => {
    setCardId(element.current?.closest('[data-card-id]')?.getAttribute('data-card-id') ?? null);
  });

  const card = cardId === null ? undefined : editing?.cards.get(cardId);
  if (editing === null || card === undefined) return <div ref={setElement} {...drag} aria-hidden="true" className="hidden" />;
  const name = editing.nameOf(card);
  const widths = cardTypeInfo(card.type)?.widths ?? { min: 1, max: gridColumns };
  const focus = { card: card.id, control: 'resize' } as const;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { id } = card;
    const { nameOf, onEdit } = editing;
    switch (event.key) {
      case 'ArrowLeft':
        onEdit((draft) => resizeCard(draft, id, -1, nameOf), focus);
        break;
      case 'ArrowRight':
        onEdit((draft) => resizeCard(draft, id, 1, nameOf), focus);
        break;
      case 'ArrowUp':
        onEdit((draft) => stepCard(draft, id, 1, nameOf), focus);
        break;
      case 'ArrowDown':
        onEdit((draft) => stepCard(draft, id, -1, nameOf), focus);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    // The root runs down the card's right edge without catching the pointer; the grip inside it does, and its events
    // reach the drag listeners on the root. It starts below the card's edit bar (`CardEditControls`, 44 px, 48 px under
    // a coarse pointer), so it never covers the bar's buttons, and leaves out the gap below the card, so the grip sits
    // at the middle of the rest. It straddles the edge: grid items do not clip in edit mode.
    <div
      ref={setElement}
      {...drag}
      role="slider"
      tabIndex={0}
      aria-label={`Resize ${name}`}
      aria-orientation="horizontal"
      aria-valuemin={widths.min}
      aria-valuemax={widths.max}
      aria-valuenow={card.w}
      aria-valuetext={`${card.w} of ${gridColumns} columns, size ${stepName(card.type, card.step)}`}
      data-layout-control="resize"
      onKeyDown={onKeyDown}
      className="group/resize pointer-events-none absolute top-11 right-0 bottom-6 z-10 flex w-6 translate-x-1/2 items-center justify-center outline-none pointer-coarse:top-12 pointer-coarse:w-11 @xl/main:bottom-8"
    >
      <div className="pointer-events-auto flex h-12 w-6 cursor-ew-resize pointer-coarse:w-11 touch-none items-center justify-center">
        <div className="flex h-11 w-5 items-center justify-center rounded-full border-2 border-primary/50 bg-background text-primary shadow-sm transition-colors duration-150 group-hover/resize:border-primary group-focus-visible/resize:outline-2 group-focus-visible/resize:outline-offset-2 group-focus-visible/resize:outline-ring group-focus-visible/resize:outline-solid">
          <GripVerticalIcon aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        </div>
      </div>
    </div>
  );
}

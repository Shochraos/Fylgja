import { GripHorizontalIcon, GripVerticalIcon } from 'lucide-react';
import { type HTMLAttributes, type KeyboardEvent, type Ref, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { cardTypeInfo, gridColumns, maxRows } from '@/lib/card-layout/card-types';
import { changeHeight, type LayoutEdit, resizeCard } from '@/lib/card-layout/layout-edits';
import { cn } from '@/lib/utils';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { type CardEditing, useCardEditing } from './card-edit';

// The two resize handles of a card on the wide grid: the one on the right edge
// changes the width and nothing else, the one on the bottom edge the height and
// nothing else. The arrow keys move the edge the way they point, a column or a
// row at a time. react-grid-layout renders the handles of every card from one
// grid-wide component and drives a drag through its own listeners on the root
// element; a handle finds its card from the grid item around it.

type Edge = 'right' | 'bottom';

interface ResizeHandleProps extends HTMLAttributes<HTMLDivElement> {
  readonly edge: Edge;
  /** react-resizable's ref, through which it reads the handle's element. */
  readonly handleRef: Ref<HTMLElement>;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref !== null && ref !== undefined) (ref as { current: T | null }).current = value;
}

/** What the slider of an edge says and does for one card. */
interface EdgeSlider {
  readonly control: 'width' | 'height';
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly now: number;
  readonly text: string;
  /** The change in columns or rows of each arrow key. */
  readonly keys: Readonly<Record<string, number>>;
  readonly change: (draft: CardLayout, delta: number) => LayoutEdit;
}

function sliderOf(edge: Edge, card: LayoutCard, { nameOf }: CardEditing): EdgeSlider {
  const info = cardTypeInfo(card.type);
  const name = nameOf(card);
  if (edge === 'right') {
    return {
      control: 'width',
      label: `Width of ${name}`,
      min: info?.widths.min ?? 1,
      max: info?.widths.max ?? gridColumns,
      now: card.w,
      text: `${card.w} of ${gridColumns} columns`,
      keys: { ArrowLeft: -1, ArrowRight: 1 },
      change: (draft, delta) => resizeCard(draft, card.id, delta, nameOf),
    };
  }
  const min = info?.rows.min ?? 1;
  const rows = card.h ?? min;
  return {
    control: 'height',
    label: `Height of ${name}`,
    min,
    max: maxRows,
    now: rows,
    text: `${rows} rows`,
    keys: { ArrowUp: -1, ArrowDown: 1 },
    change: (draft, delta) => changeHeight(draft, card.id, delta, nameOf),
  };
}

export function ResizeHandle({ edge, handleRef, ...drag }: ResizeHandleProps) {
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
  const slider = sliderOf(edge, card, editing);
  const right = edge === 'right';
  const Grip = right ? GripVerticalIcon : GripHorizontalIcon;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = slider.keys[event.key];
    if (delta === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    editing.onEdit((draft) => slider.change(draft, delta), { card: card.id, control: slider.control });
  };

  return (
    // The root runs along the card's edge without catching the pointer; the grip inside it does, and its events reach
    // the drag listeners on the root. The right one starts below the card's bar (`CardEditControls`, `h-8`), so the grip
    // sits at the middle of the card's edge, which it straddles: grid items do not clip in edit mode. The bottom one
    // stays inside the card, because the next card's bar begins right below it.
    <div
      ref={setElement}
      {...drag}
      role="slider"
      tabIndex={0}
      aria-label={slider.label}
      aria-orientation={right ? 'horizontal' : 'vertical'}
      aria-valuemin={slider.min}
      aria-valuemax={slider.max}
      aria-valuenow={slider.now}
      aria-valuetext={slider.text}
      data-layout-control={slider.control}
      onKeyDown={onKeyDown}
      className={cn(
        'group/resize pointer-events-none absolute z-10 flex justify-center outline-none',
        right
          ? 'top-8 right-0 bottom-0 w-6 translate-x-1/2 items-center pointer-coarse:w-11'
          : 'inset-x-0 bottom-0 h-6 items-end pointer-coarse:h-11',
      )}
    >
      <div
        className={cn(
          'pointer-events-auto flex touch-none justify-center',
          right
            ? 'h-12 w-6 cursor-ew-resize items-center pointer-coarse:w-11'
            : 'h-6 w-12 cursor-ns-resize items-end pb-0.5 pointer-coarse:h-11',
        )}
      >
        <div
          className={cn(
            'flex items-center justify-center rounded-full border-2 border-primary/50 bg-background text-primary shadow-sm transition-colors duration-150 group-hover/resize:border-primary group-focus-visible/resize:outline-2 group-focus-visible/resize:outline-offset-2 group-focus-visible/resize:outline-ring group-focus-visible/resize:outline-solid',
            right ? 'h-11 w-5' : 'h-5 w-11',
          )}
        >
          <Grip aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        </div>
      </div>
    </div>
  );
}

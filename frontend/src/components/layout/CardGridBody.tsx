import { type ReactElement, type Ref, type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type EventCallback, GridLayout, type Layout, type ResizeHandleAxis } from 'react-grid-layout';
import { MAX_GRID_ROWS } from 'react-grid-layout/core';
import { cardTypeInfo, gridColumns } from '@/lib/card-layout/card-types';
import type { NameOf } from '@/lib/card-layout/layout-edits';
import { toGridItems } from '@/lib/card-layout/slots';
import { cn } from '@/lib/utils';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { CardEditControls } from './CardEditControls';
import { CardEditContext, type CardEditing, type ChangeAccount, type FocusTarget } from './card-edit';
import { defaultNameOf, droppedEdit, reorderedEdit, resizedEdit } from './grid-edits';
import { MeasuredCard } from './MeasuredCard';
import { ResizeHandle } from './ResizeHandle';
import { gridProbeClassName, useGridGeometry } from './use-grid-geometry';

// The cards on react-grid-layout: ten columns on the wide grid, one below,
// one-pixel rows with each card as high as its measured content. In edit mode
// the cards drag and resize, and each drop reaches the draft as an edit.

/** A card of the layout with what it shows. */
export interface ShownCard {
  readonly card: LayoutCard;
  readonly content: ReactElement;
}

/** What the grid last rendered: its items, and whether they stood on the ten-column grid. */
export interface RenderedGrid {
  readonly items: Layout;
  readonly wide: boolean;
}

/** The cards in reading order: by row slot and column on the wide grid, in the one-column order on one column. */
function placedCards(shown: readonly ShownCard[], narrow: readonly string[], wide: boolean): ShownCard[] {
  if (wide) return [...shown].sort((a, b) => a.card.y - b.card.y || a.card.x - b.card.x);
  const rank = (id: string) => {
    const index = narrow.indexOf(id);
    return index < 0 ? narrow.length : index;
  };
  return [...shown]
    .sort((a, b) => rank(a.card.id) - rank(b.card.id))
    .map((item, index) => ({ ...item, card: { ...item.card, x: 0, y: index, w: 1 } }));
}

/** Whether `items` give every card its measured height: the grid has placed the cards as they are. */
function placesMeasured(items: Layout, heights: ReadonlyMap<string, number>, ids: readonly string[]): boolean {
  return ids.every((id) => {
    const height = heights.get(id);
    return height !== undefined && items.some((item) => item.i === id && item.h === Math.min(height, MAX_GRID_ROWS));
  });
}

/** The edit-mode wiring of the grid; `null` outside edit mode. */
interface GridEdit {
  /** The draft, clamped. */
  readonly draft: CardLayout;
  readonly nameOf: NameOf;
  readonly onEdit: CardEditing['onEdit'];
  readonly focus: (target: FocusTarget) => void;
  readonly changeAccount?: ChangeAccount;
}

interface CardGridBodyProps {
  readonly shown: readonly ShownCard[];
  readonly narrow: readonly string[];
  /** Where the grid keeps what it rendered last, which Done turns into slots. */
  readonly rendered: RefObject<RenderedGrid | null>;
  readonly edit: GridEdit | null;
}

/** react-grid-layout renders the one handle per card from this, on the right edge. */
const resizeHandle = (_axis: ResizeHandleAxis, ref: Ref<HTMLElement>) => <ResizeHandle handleRef={ref} />;

export function CardGridBody({ shown, narrow, rendered, edit }: CardGridBodyProps) {
  const { geometry, containerRef, probeRef } = useGridGeometry();
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  // Hidden until the grid has placed the cards with their measured heights, so it never shows them stacked on each other.
  const [placed, setPlaced] = useState(false);
  const onHeight = useCallback((id: string, height: number) => {
    setHeights((current) => (current.get(id) === height ? current : new Map(current).set(id, height)));
  }, []);

  const wide = geometry?.wide === true;
  const editing = edit !== null;
  const cards = geometry === null ? [] : placedCards(shown, narrow, wide);
  const measured = toGridItems(
    cards.map(({ card }) => card),
    heights,
  );
  // While editing on the wide grid, a width drag stays within the card type's limits.
  const items: Layout =
    editing && wide
      ? measured.map((item) => {
          const widths = cardTypeInfo(shown.find(({ card }) => card.id === item.i)?.card.type ?? '')?.widths;
          return widths === undefined ? item : { ...item, minW: widths.min, maxW: widths.max };
        })
      : measured;
  const ids = cards.map(({ card }) => card.id);
  const latest = useRef({ heights, ids });
  useLayoutEffect(() => {
    latest.current = { heights, ids };
    rendered.current = geometry === null ? null : { items, wide };
  });
  useLayoutEffect(
    () => () => {
      rendered.current = null;
    },
    [rendered],
  );
  const onLayoutChange = useCallback((layout: Layout) => {
    if (placesMeasured(layout, latest.current.heights, latest.current.ids)) setPlaced(true);
  }, []);

  const gap = geometry?.gap ?? 0;
  const columns = wide ? gridColumns : 1;
  const gridConfig = useMemo(
    () => ({ cols: columns, rowHeight: 1, margin: [gap, 0] as const, containerPadding: [0, 0] as const }),
    [columns, gap],
  );
  // The user-select hacks would inject a <style> element; the grid takes `select-none` in edit mode instead.
  const dragConfig = useMemo(
    () => ({ enabled: editing, handle: '[data-move-handle]', cancel: '[data-layout-control="menu"]', enableUserSelectHack: false }),
    [editing],
  );
  const resizable = editing && wide;
  const resizeConfig = useMemo(
    () => ({
      enabled: resizable,
      handles: resizable ? (['e'] as const) : ([] as const),
      handleComponent: resizeHandle,
      enableUserSelectHack: false,
    }),
    [resizable],
  );

  const nameOf = edit?.nameOf ?? defaultNameOf;
  const onDragStop: EventCallback = (layout, before, after) => {
    if (edit === null || before === null || after === null || (before.x === after.x && before.y === after.y)) return;
    const moved = wide ? droppedEdit(layout, after.i, nameOf) : reorderedEdit(layout, after.i, nameOf);
    edit.onEdit(moved, { card: after.i, control: 'move' });
  };
  const onResizeStop: EventCallback = (layout, before, after) => {
    if (edit === null || before === null || after === null || before.w === after.w) return;
    edit.onEdit(resizedEdit(layout, after.i, nameOf), { card: after.i, control: 'resize' });
  };

  const editingValue: CardEditing | null = useMemo(
    () =>
      edit === null
        ? null
        : {
            cards: new Map(edit.draft.cards.map((card) => [card.id, card])),
            nameOf: edit.nameOf,
            narrow: !wide,
            onEdit: edit.onEdit,
            focus: edit.focus,
            ...(edit.changeAccount === undefined ? {} : { changeAccount: edit.changeAccount }),
          },
    [edit, wide],
  );

  return (
    // The negative margin takes back the gap below the last card; outside edit mode the outer box clips that gap
    // (`card-grid-end`), so the page ends where it did before the grid.
    <div className={cn('flow-root min-w-0', !editing && 'card-grid-end')}>
      <div ref={containerRef} className="relative -mb-6 min-w-0 @xl/main:-mb-8">
        <div ref={probeRef} aria-hidden="true" className={gridProbeClassName} />
        {geometry === null ? null : (
          <CardEditContext value={editingValue}>
            <GridLayout
              width={geometry.width}
              layout={items}
              gridConfig={gridConfig}
              dragConfig={dragConfig}
              resizeConfig={resizeConfig}
              onLayoutChange={onLayoutChange}
              onDragStop={onDragStop}
              onResizeStop={onResizeStop}
              className={cn(editing ? 'select-none motion-reduce:transition-none' : 'transition-none', !placed && 'invisible')}
            >
              {cards.map(({ card, content }) => (
                <div
                  key={card.id}
                  data-card-id={card.id}
                  // In edit mode nothing clips, so the resize handle can straddle the card's edge.
                  className={cn(
                    'card-grid-item @container/card',
                    editing ? 'overflow-visible motion-reduce:transition-none' : 'transition-none',
                  )}
                >
                  <MeasuredCard id={card.id} onHeight={onHeight}>
                    <div className="relative">
                      <div inert={editing}>{content}</div>
                      {edit === null ? null : (
                        <CardEditControls card={edit.draft.cards.find((item) => item.id === card.id) ?? card} draft={edit.draft} />
                      )}
                    </div>
                  </MeasuredCard>
                </div>
              ))}
            </GridLayout>
          </CardEditContext>
        )}
      </div>
    </div>
  );
}

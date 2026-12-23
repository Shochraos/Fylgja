import { type ReactElement, type Ref, type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type EventCallback, GridLayout, type Layout, type ResizeHandleAxis } from 'react-grid-layout';
import { gridBounds, MAX_GRID_ROWS, minMaxSize } from 'react-grid-layout/core';
import { cardTypeInfo, gridColumns, maxRows } from '@/lib/card-layout/card-types';
import type { NameOf } from '@/lib/card-layout/layout-edits';
import { toGridItems } from '@/lib/card-layout/slots';
import { cn } from '@/lib/utils';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { CardEditControls } from './CardEditControls';
import { CardEditContext, type CardEditing, type ChangeItem, type FocusTarget } from './card-edit';
import { FollowsContentContext } from './card-room';
import { setHeightAttribute } from './content-rows';
import { defaultNameOf, droppedEdit, heightEdit, reorderedEdit, widthEdit } from './grid-edits';
import { spanOfRows, wholeRows } from './grid-rows';
import { MeasuredCard } from './MeasuredCard';
import { ResizeHandle } from './ResizeHandle';
import { useContentRows } from './use-content-rows';
import type { GridGeometry } from './use-grid-geometry';
import { useSettledHeights } from './use-settled-heights';

// The cards on react-grid-layout: ten columns on the wide grid, one below. The
// grid counts in pixels: a card with a height takes its rows, every other card
// its measured height. In edit mode the cards drag and resize, and each drop
// reaches the draft as an edit.

/** A card as it shows, with what it shows. */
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

/** The pixels each card takes on the grid, its gap included: from its rows, else as measured; none for a card not measured yet. */
function spansOf(cards: readonly LayoutCard[], measured: ReadonlyMap<string, number>, row: number): ReadonlyMap<string, number> {
  return new Map(
    cards.flatMap(({ id, h }): [string, number][] => {
      const span = h === undefined ? measured.get(id) : spanOfRows(h, row);
      return span === undefined ? [] : [[id, span]];
    }),
  );
}

/** Whether `items` give every card its height: the grid has placed the cards as they are. */
function placesAll(items: Layout, spans: ReadonlyMap<string, number>, ids: readonly string[]): boolean {
  return ids.every((id) => {
    const span = spans.get(id);
    return span !== undefined && items.some((item) => item.i === id && item.h === Math.min(span, MAX_GRID_ROWS));
  });
}

/** `item` with the sizes a drag of its handles may give a card of `type`. */
function withLimits(item: Layout[number], type: string, row: number): Layout[number] {
  const info = cardTypeInfo(type);
  if (info === undefined) return item;
  const { widths, rows } = info;
  return { ...item, minW: widths.min, maxW: widths.max, minH: spanOfRows(rows.min, row), maxH: spanOfRows(maxRows, row) };
}

/** The edit-mode wiring of the grid; `null` outside edit mode. */
interface GridEdit {
  /** The draft as it shows: clamped, with the measured heights. */
  readonly draft: CardLayout;
  readonly nameOf: NameOf;
  readonly onEdit: CardEditing['onEdit'];
  /** Called on the wide grid with the measured rows of the cards that have no height. */
  readonly onMeasured: (rows: ReadonlyMap<string, number>) => void;
  readonly focus: (target: FocusTarget) => void;
  readonly changeItem: ChangeItem;
}

interface CardGridBodyProps {
  readonly shown: readonly ShownCard[];
  readonly narrow: readonly string[];
  /** The grid's geometry; `null` until measured. */
  readonly geometry: GridGeometry | null;
  /** Where the grid keeps what it rendered last, which Done turns into slots. */
  readonly rendered: RefObject<RenderedGrid | null>;
  readonly edit: GridEdit | null;
}

/** react-grid-layout renders the handles of every card from this: one on the right edge, one on the bottom edge. */
const resizeHandle = (axis: ResizeHandleAxis, ref: Ref<HTMLElement>) => (
  <ResizeHandle edge={axis === 's' ? 'bottom' : 'right'} handleRef={ref} />
);

const noCards: readonly LayoutCard[] = [];

export function CardGridBody({ shown, narrow, geometry, rendered, edit }: CardGridBodyProps) {
  const container = useRef<HTMLDivElement | null>(null);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  // Hidden until the grid has placed the cards with their heights, so it never shows them stacked on each other.
  const [placed, setPlaced] = useState(false);
  const onHeight = useCallback((id: string, height: number) => {
    setHeights((current) => (current.get(id) === height ? current : new Map(current).set(id, height)));
  }, []);

  const wide = geometry?.wide === true;
  const gap = geometry?.gap ?? 0;
  const editing = edit !== null;
  const resizable = editing && wide;
  const cards = geometry === null ? [] : placedCards(shown, narrow, wide);
  const placedLayout = cards.map(({ card }) => card);
  const spans = spansOf(placedLayout, heights, gap);
  const placedItems = toGridItems(placedLayout, spans);
  // While editing on the wide grid, a resize stays within the card type's limits.
  const items: Layout = resizable
    ? placedItems.map((item) => withLimits(item, placedLayout.find(({ id }) => id === item.i)?.type ?? '', gap))
    : placedItems;
  const ids = placedLayout.map(({ id }) => id);
  const latest = useRef({ spans, ids });
  const mounted = useRef(false);
  useLayoutEffect(() => {
    latest.current = { spans, ids };
    rendered.current = geometry === null ? null : { items, wide };
    if (geometry === null || mounted.current) return;
    // The grid takes its first items as they are and reports only later changes: with every height known from the
    // start there is none.
    mounted.current = true;
    if (placesAll(items, spans, ids)) setPlaced(true);
  });
  useLayoutEffect(
    () => () => {
      rendered.current = null;
    },
    [rendered],
  );
  const onLayoutChange = useCallback((layout: Layout) => {
    if (placesAll(layout, latest.current.spans, latest.current.ids)) setPlaced(true);
  }, []);

  useSettledHeights({
    container,
    cards: resizable ? placedLayout : noCards,
    geometry,
    onMeasured: (rows) => edit?.onMeasured(rows),
  });

  const columns = wide ? gridColumns : 1;
  const gridConfig = useMemo(
    () => ({ cols: columns, rowHeight: 1, margin: [gap, 0] as const, containerPadding: [0, 0] as const }),
    [columns, gap],
  );
  const constraints = useMemo(() => [gridBounds, minMaxSize, ...(resizable ? [wholeRows(gap)] : [])], [resizable, gap]);
  // The user-select hacks would inject a <style> element; the grid takes `select-none` in edit mode instead.
  const dragConfig = useMemo(
    () => ({ enabled: editing, handle: '[data-move-handle]', cancel: '[data-layout-control="menu"]', enableUserSelectHack: false }),
    [editing],
  );
  const resizeConfig = useMemo(
    () => ({
      enabled: resizable,
      handles: resizable ? (['e', 's'] as const) : ([] as const),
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
    if (edit === null || before === null || after === null) return;
    if (before.w !== after.w) edit.onEdit(widthEdit(layout, after.i, nameOf), { card: after.i, control: 'width' });
    else if (before.h !== after.h) edit.onEdit(heightEdit(layout, after.i, gap, nameOf), { card: after.i, control: 'height' });
  };

  const { measuring, rowsForContent } = useContentRows(container, gap);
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
            changeItem: edit.changeItem,
            rowsForContent,
          },
    [edit, wide, rowsForContent],
  );

  return (
    // The negative margin takes back the gap below the last card; outside edit mode the outer box clips that gap
    // (`card-grid-end`), so the page ends where it did before the grid. While the wide grid is edited, no gap stands
    // below a card.
    <div className={cn('flow-root min-w-0', !editing && 'card-grid-end')}>
      <div ref={container} className={cn('relative min-w-0', !resizable && '-mb-6 @xl/main:-mb-8')}>
        {geometry === null ? null : (
          <CardEditContext value={editingValue}>
            <GridLayout
              width={geometry.width}
              layout={items}
              gridConfig={gridConfig}
              constraints={constraints}
              dragConfig={dragConfig}
              resizeConfig={resizeConfig}
              onLayoutChange={onLayoutChange}
              onDragStop={onDragStop}
              onResizeStop={onResizeStop}
              className={cn(
                editing ? 'select-none motion-reduce:transition-none' : 'transition-none',
                resizable && 'card-grid-bars',
                !placed && 'invisible',
              )}
            >
              {cards.map(({ card, content }) => (
                <div
                  key={card.id}
                  data-card-id={card.id}
                  {...(card.h === undefined || card.id === measuring ? {} : { [setHeightAttribute]: '' })}
                  // In edit mode nothing clips, so the width handle can straddle the card's edge.
                  className={cn(
                    'card-grid-item @container/card',
                    editing ? 'overflow-visible motion-reduce:transition-none' : 'transition-none',
                  )}
                >
                  <MeasuredCard id={card.id} gapBelow={!resizable} followsContent={card.h === undefined} onHeight={onHeight}>
                    {edit === null ? null : (
                      <CardEditControls card={edit.draft.cards.find((item) => item.id === card.id) ?? card} draft={edit.draft} />
                    )}
                    <div inert={editing} className="set-height:min-h-0 set-height:flex-1">
                      <FollowsContentContext value={card.id === measuring}>{content}</FollowsContentContext>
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

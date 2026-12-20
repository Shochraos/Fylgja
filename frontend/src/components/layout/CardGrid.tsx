import { type ReactElement, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GridLayout, type Layout } from 'react-grid-layout';
import { MAX_GRID_ROWS } from 'react-grid-layout/core';
import { gridColumns } from '@/lib/card-layout/card-types';
import { clampLayout } from '@/lib/card-layout/clamp';
import { toGridItems } from '@/lib/card-layout/slots';
import { cn } from '@/lib/utils';
import type { ViewPage } from '@/lib/view-options';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { EmptyLayout } from './EmptyLayout';
import { MeasuredCard } from './MeasuredCard';
import { gridProbeClassName, useGridGeometry } from './use-grid-geometry';

// The shared card grid of Dashboard, Categories and Forecast. From 48rem of
// `main` content width the layout's cards stand on ten columns; below, its
// one-column order stands on one. Each card is as high as its content: rows are
// one pixel, the vertical margin is 0, and each card's measured height includes
// the gap below it, so vertical compaction keeps cards one gap apart. The grid
// is read-only here: nothing drags or resizes.

/** A card of the layout with what it shows. */
interface ShownCard {
  readonly card: LayoutCard;
  readonly content: ReactElement;
}

interface CardGridProps {
  readonly page: ViewPage;
  /** The layout the page shows, of any page (a card's type is a string); widths and steps are clamped to today's limits here. */
  readonly layout: CardLayout;
  /** What `card` shows; `null` for a card with nothing to show for this user, which then takes no room. */
  readonly render: (card: LayoutCard) => ReactElement | null;
}

export function CardGrid({ page, layout, render }: CardGridProps) {
  const clamped = useMemo(() => clampLayout(page, layout), [page, layout]);
  const shown = clamped.cards.flatMap((card): ShownCard[] => {
    const content = render(card);
    return content === null ? [] : [{ card, content }];
  });
  if (shown.length === 0) return <EmptyLayout />;
  return <CardGridBody shown={shown} narrow={clamped.narrow} />;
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

function CardGridBody({ shown, narrow }: { readonly shown: readonly ShownCard[]; readonly narrow: readonly string[] }) {
  const { geometry, containerRef, probeRef } = useGridGeometry();
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  // Hidden until the grid has placed the cards with their measured heights, so it never shows them stacked on each other.
  const [placed, setPlaced] = useState(false);
  const onHeight = useCallback((id: string, height: number) => {
    setHeights((current) => (current.get(id) === height ? current : new Map(current).set(id, height)));
  }, []);

  const cards = geometry === null ? [] : placedCards(shown, narrow, geometry.wide);
  const items = toGridItems(
    cards.map(({ card }) => card),
    heights,
  );
  const ids = cards.map(({ card }) => card.id);
  const latest = useRef({ heights, ids });
  useLayoutEffect(() => {
    latest.current = { heights, ids };
  });
  const onLayoutChange = useCallback((layout: Layout) => {
    if (placesMeasured(layout, latest.current.heights, latest.current.ids)) setPlaced(true);
  }, []);

  const gap = geometry?.gap ?? 0;
  const columns = geometry?.wide === true ? gridColumns : 1;
  const gridConfig = useMemo(
    () => ({ cols: columns, rowHeight: 1, margin: [gap, 0] as const, containerPadding: [0, 0] as const }),
    [columns, gap],
  );

  return (
    // The negative margin takes back the gap below the last card.
    <div ref={containerRef} className="relative -mb-6 min-w-0 @xl/main:-mb-8">
      <div ref={probeRef} aria-hidden="true" className={gridProbeClassName} />
      {geometry === null ? null : (
        <GridLayout
          width={geometry.width}
          layout={items}
          gridConfig={gridConfig}
          dragConfig={{ enabled: false, enableUserSelectHack: false }}
          resizeConfig={{ enabled: false, enableUserSelectHack: false }}
          onLayoutChange={onLayoutChange}
          className={cn('transition-none', !placed && 'invisible')}
        >
          {cards.map(({ card, content }) => (
            <div key={card.id} className="card-grid-item @container/card transition-none">
              <MeasuredCard id={card.id} onHeight={onHeight}>
                {content}
              </MeasuredCard>
            </div>
          ))}
        </GridLayout>
      )}
    </div>
  );
}

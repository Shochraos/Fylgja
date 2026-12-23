import { type ReactElement, useCallback, useMemo, useRef, useState } from 'react';
import { useOfferLayoutEdit } from '@/components/shell/page-layout-edit';
import { type ItemChoices, itemLabel } from '@/lib/card-layout/card-items';
import { cardName } from '@/lib/card-layout/card-types';
import { clampLayout } from '@/lib/card-layout/clamp';
import { type LayoutEdit, type NameOf, withHeights } from '@/lib/card-layout/layout-edits';
import { shownCard } from '@/lib/card-layout/shown-card';
import { toSlots } from '@/lib/card-layout/slots';
import type { LayoutEditor } from '@/lib/card-layout/use-layout-editor';
import type { ViewPage } from '@/lib/view-options';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { CardGridBody, type RenderedGrid, type ShownCard } from './CardGridBody';
import type { FocusTarget } from './card-edit';
import { EmptyLayout } from './EmptyLayout';
import { narrowOf } from './grid-edits';
import { LayoutToolbar } from './LayoutToolbar';
import { useGridDialogs } from './use-grid-dialogs';
import { useGridFocus } from './use-grid-focus';
import { gridProbeClassName, useGridGeometry } from './use-grid-geometry';

// The shared card grid of Dashboard, Categories and Forecast. From 48rem of
// `main` content width the layout's cards stand on ten columns, each as high as
// its rows say or, without a height, as its content; below, its one-column order
// stands on one column and every card is as high as its content. Vertical
// compaction keeps cards one gap apart.
//
// Outside edit mode nothing drags or resizes. In edit mode (the page's
// `LayoutEditor`) the grid shows the draft: cards drag by their move handle and
// change width and height by the handles on their right and bottom edges, their
// content is inert, and the grid moves with transitions unless the user asks for
// reduced motion.

interface CardGridProps {
  readonly page: ViewPage;
  /** The layout the page shows, of any page (a card's type is a string); its sizes are clamped to today's limits here. */
  readonly layout: CardLayout;
  /**
   * What `card` shows; `null` for a card with nothing to show for this user, which then takes no room. `card` and the
   * page's `cards` are as they show: with a height only where it counts, at the size step they show.
   */
  readonly render: (card: LayoutCard, cards: readonly LayoutCard[]) => ReactElement | null;
  /** The page's edit mode; without it the grid stays read-only. */
  readonly editor?: LayoutEditor;
  /** Whether the user owns a bank account: Add card offers the cards that need one only then. */
  readonly ownsBankAccount?: boolean;
  /** The items the page's bound cards may show; each card is named by its item in the controls and the live region. */
  readonly items?: ItemChoices;
}

const noItems: ItemChoices = {};
const noRows: ReadonlyMap<string, number> = new Map();

export function CardGrid({ page, layout, render, editor, ownsBankAccount = true, items = noItems }: CardGridProps) {
  const draft = editor?.draft ?? null;
  const editing = editor !== undefined && draft !== null;
  const { frame, keep, focus } = useGridFocus(editing);
  const { geometry, probeRef } = useGridGeometry(frame);
  const wide = geometry?.wide === true;

  // The heights edit mode measured for the cards without one. They show at once, but reach the draft only with an edit
  // on the wide grid: whoever edits the one-column order alone has set no height, and Done saves none.
  const [measuredRows, setMeasuredRows] = useState(noRows);
  const source = useMemo(() => (draft === null ? layout : withHeights(draft, measuredRows)), [draft, layout, measuredRows]);
  const clamped = useMemo(() => clampLayout(page, source), [page, source]);
  const asShown = clamped.cards.map((card) => shownCard(card, wide));
  const shown = asShown.flatMap((card): ShownCard[] => {
    const content = render(card, asShown);
    return content === null ? [] : [{ card, content }];
  });
  const shownIds = new Set(shown.map(({ card }) => card.id));
  const shownCards = clamped.cards.filter(({ id }) => shownIds.has(id));
  // Edit mode starts from the cards the page shows: a card with nothing to show for this user is not offered,
  // and leaves the stored layout on Done.
  const start = () => {
    setMeasuredRows(noRows);
    editor?.start({ cards: shownCards, narrow: narrowOf(shownCards, clamped.narrow) });
  };
  const onMeasured = useCallback((rows: ReadonlyMap<string, number>) => setMeasuredRows((current) => new Map([...current, ...rows])), []);
  useOfferLayoutEdit(editor !== undefined, editor?.available === true && !editing, start);

  const rendered = useRef<RenderedGrid | null>(null);

  const onEdit = useCallback(
    (edit: (current: CardLayout) => LayoutEdit, target: FocusTarget | null) => {
      if (editor === undefined) return;
      const changed = editor.apply(wide ? (current) => edit(withHeights(current, measuredRows)) : edit);
      if (changed !== null && target !== null) keep(target);
    },
    [editor, keep, wide, measuredRows],
  );

  const nameOf: NameOf = (card) => cardName(card, itemLabel(items, card));
  const { openAdd, changeItem, dialogs } = useGridDialogs({
    catalogue: { page, ownsBankAccount, items },
    draft: clamped,
    nameOf,
    onEdit,
    focus,
  });

  const finish = () => {
    if (editor === undefined || draft === null) return;
    const grid = rendered.current;
    const kept = clampLayout(page, draft).cards.filter(({ id }) => shownIds.has(id));
    // The slots the cards show at on the wide grid, from their rendered places; the one-column order changes no slot.
    const cards = grid?.wide === true ? toSlots(grid.items, kept) : kept;
    editor.done({ cards, narrow: narrowOf(cards, clamped.narrow) });
  };

  return (
    <div ref={frame} className="relative flex min-w-0 flex-col gap-6 outline-none @xl/main:gap-8">
      <div ref={probeRef} aria-hidden="true" className={gridProbeClassName} />
      {editing ? (
        <LayoutToolbar
          announcement={editor.announcement}
          onAdd={openAdd}
          onReset={editor.resetLayout}
          onCancel={editor.cancel}
          onDone={finish}
        />
      ) : null}
      {shown.length === 0 ? (
        <EmptyLayout {...(editor === undefined || editing ? {} : { onEdit: start })} editUnavailable={editor?.available !== true} />
      ) : (
        <CardGridBody
          shown={shown}
          narrow={clamped.narrow}
          geometry={geometry}
          rendered={rendered}
          edit={editing ? { draft: clamped, nameOf, onEdit, onMeasured, focus, changeItem } : null}
        />
      )}
      {editing ? dialogs : null}
    </div>
  );
}

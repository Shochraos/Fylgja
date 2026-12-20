import { type ReactElement, useCallback, useMemo, useRef } from 'react';
import { useOfferLayoutEdit } from '@/components/shell/page-layout-edit';
import { clampLayout } from '@/lib/card-layout/clamp';
import type { LayoutEdit, NameOf } from '@/lib/card-layout/layout-edits';
import { toSlots } from '@/lib/card-layout/slots';
import type { LayoutEditor } from '@/lib/card-layout/use-layout-editor';
import type { ViewPage } from '@/lib/view-options';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { AccountChoice } from './AccountPicker';
import { CardGridBody, type RenderedGrid, type ShownCard } from './CardGridBody';
import type { FocusTarget } from './card-edit';
import { EmptyLayout } from './EmptyLayout';
import { defaultNameOf, narrowOf } from './grid-edits';
import { LayoutToolbar } from './LayoutToolbar';
import { useGridDialogs } from './use-grid-dialogs';
import { useGridFocus } from './use-grid-focus';

// The shared card grid of Dashboard, Categories and Forecast. From 48rem of
// `main` content width the layout's cards stand on ten columns; below, its
// one-column order stands on one. Each card is as high as its content: rows are
// one pixel, the vertical margin is 0, and each card's measured height includes
// the gap below it, so vertical compaction keeps cards one gap apart.
//
// Outside edit mode nothing drags or resizes. In edit mode (the page's
// `LayoutEditor`) the grid shows the draft: cards drag by their move handle and
// change width by the handle on their right edge, their content is inert, and
// the grid moves with transitions unless the user asks for reduced motion.

interface CardGridProps {
  readonly page: ViewPage;
  /** The layout the page shows, of any page (a card's type is a string); widths and steps are clamped to today's limits here. */
  readonly layout: CardLayout;
  /** What `card` shows; `null` for a card with nothing to show for this user, which then takes no room. */
  readonly render: (card: LayoutCard) => ReactElement | null;
  /** The page's edit mode; without it the grid stays read-only. */
  readonly editor?: LayoutEditor;
  /** Whether the user owns a bank account: Add card offers the cards that need one only then. */
  readonly ownsBankAccount?: boolean;
  /** A card's name in the controls and the live region; an Account card is named by its account. */
  readonly nameOf?: NameOf;
  /** The accounts the page offers Account cards for; without them Add card lists no Account card and none changes account. */
  readonly accounts?: readonly AccountChoice[];
}

export function CardGrid({ page, layout, render, editor, ownsBankAccount = true, nameOf = defaultNameOf, accounts }: CardGridProps) {
  const draft = editor?.draft ?? null;
  const editing = editor !== undefined && draft !== null;
  const source = draft ?? layout;
  const clamped = useMemo(() => clampLayout(page, source), [page, source]);
  const shown = clamped.cards.flatMap((card): ShownCard[] => {
    const content = render(card);
    return content === null ? [] : [{ card, content }];
  });
  const shownCards = shown.map(({ card }) => card);
  // Edit mode starts from the cards the page shows: a card with nothing to show for this user is not offered,
  // and leaves the stored layout on Done.
  const start = () => editor?.start({ cards: shownCards, narrow: narrowOf(shownCards, clamped.narrow) });
  useOfferLayoutEdit(editor !== undefined, editor?.available === true && !editing, start);

  const rendered = useRef<RenderedGrid | null>(null);
  const { frame, keep, focus } = useGridFocus(editing);

  const onEdit = useCallback(
    (edit: (current: CardLayout) => LayoutEdit, target: FocusTarget | null) => {
      if (editor === undefined) return;
      const changed = editor.apply(edit);
      if (changed !== null && target !== null) keep(target);
    },
    [editor, keep],
  );

  const { openAdd, changeAccount, dialogs } = useGridDialogs({ page, draft: clamped, ownsBankAccount, nameOf, accounts, onEdit, focus });

  const finish = () => {
    if (editor === undefined) return;
    const grid = rendered.current;
    // The slots the cards show at on the wide grid, from their rendered places; the one-column order changes no slot.
    const cards = grid?.wide === true ? toSlots(grid.items, shownCards) : shownCards;
    editor.done({ cards, narrow: narrowOf(cards, clamped.narrow) });
  };

  return (
    <div ref={frame} className="flex min-w-0 flex-col gap-6 outline-none @xl/main:gap-8">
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
          rendered={rendered}
          edit={
            editing
              ? {
                  draft: clamped,
                  nameOf,
                  onEdit,
                  focus,
                  ...(changeAccount === undefined ? {} : { changeAccount }),
                }
              : null
          }
        />
      )}
      {editing ? dialogs : null}
    </div>
  );
}

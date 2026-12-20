import { type ReactElement, type Ref, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type EventCallback, GridLayout, type Layout, type ResizeHandleAxis } from 'react-grid-layout';
import { MAX_GRID_ROWS } from 'react-grid-layout/core';
import { useLayoutEditReturnFocus, useOfferLayoutEdit } from '@/components/shell/page-layout-edit';
import { cardName, cardTypeInfo, gridColumns } from '@/lib/card-layout/card-types';
import { clampLayout } from '@/lib/card-layout/clamp';
import { addCard, changeAccount, type LayoutEdit, type NameOf } from '@/lib/card-layout/layout-edits';
import { toGridItems, toSlots } from '@/lib/card-layout/slots';
import type { LayoutEditor } from '@/lib/card-layout/use-layout-editor';
import { cn } from '@/lib/utils';
import type { ViewPage } from '@/lib/view-options';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { AccountChoice } from './AccountPicker';
import { AddCardDialog } from './AddCardDialog';
import { CardEditControls } from './CardEditControls';
import { ChangeAccountDialog } from './ChangeAccountDialog';
import { CardEditContext, type CardEditing, type ChangeAccount, controlSelector, type FocusTarget } from './card-edit';
import { EmptyLayout } from './EmptyLayout';
import { LayoutToolbar } from './LayoutToolbar';
import { MeasuredCard } from './MeasuredCard';
import { ResizeHandle } from './ResizeHandle';
import { gridProbeClassName, useGridGeometry } from './use-grid-geometry';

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

/** A card of the layout with what it shows. */
interface ShownCard {
  readonly card: LayoutCard;
  readonly content: ReactElement;
}

/** What the grid last rendered: its items, and whether they stood on the ten-column grid. */
interface RenderedGrid {
  readonly items: Layout;
  readonly wide: boolean;
}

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

const defaultNameOf: NameOf = (card) => cardName(card);

/** `narrow` with exactly the ids of `cards`, each once: unknown and repeated ids dropped, missing ones at the end. */
function narrowOf(cards: readonly LayoutCard[], narrow: readonly string[]): string[] {
  const ids = new Set(cards.map((card) => card.id));
  const kept = new Set(narrow.filter((id) => ids.has(id)));
  return [...kept, ...[...ids].filter((id) => !kept.has(id))];
}

/** Focuses the control `target` inside `frame`, or Add card when the target's card has gone. */
function focusIn(frame: HTMLElement | null, target: FocusTarget): void {
  if (frame === null) return;
  const element =
    frame.querySelector<HTMLElement>(controlSelector(target)) ??
    frame.querySelector<HTMLElement>(controlSelector({ card: null, control: 'add' }));
  if (element !== null && element !== document.activeElement) element.focus();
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

  const frame = useRef<HTMLDivElement | null>(null);
  const rendered = useRef<RenderedGrid | null>(null);
  const pendingFocus = useRef<FocusTarget | null>(null);
  const [adding, setAdding] = useState(false);
  // The Account card whose account the picker changes; the last one stays, so the focus can go back to its menu.
  const [changing, setChanging] = useState<{ readonly card: LayoutCard; readonly open: boolean } | null>(null);
  // An account goes on one Account card at most: the picker offers those no card of the draft shows.
  const freeAccounts = accounts?.filter((account) => !clamped.cards.some((card) => card.account === account.id));

  // After an edit, the control that made it keeps the focus, even when the grid moved its card in the page.
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (target !== null) focusIn(frame.current, target);
  });

  // Leaving edit mode removes the control that had the focus. It goes back where edit mode started: to the docked
  // panel's Edit layout button, else to the page heading; outside a page with a panel the grid takes it.
  const returnFocus = useLayoutEditReturnFocus();
  const wasEditing = useRef(editing);
  useEffect(() => {
    const left = wasEditing.current && !editing;
    wasEditing.current = editing;
    const element = frame.current;
    const active = document.activeElement;
    if (!left || element === null || (active !== null && active !== document.body && active.isConnected)) return;
    if (returnFocus !== null) {
      returnFocus();
      return;
    }
    element.setAttribute('tabindex', '-1');
    element.addEventListener('blur', () => element.removeAttribute('tabindex'), { once: true });
    element.focus({ preventScroll: true });
  }, [editing, returnFocus]);

  const onEdit = useCallback(
    (edit: (current: CardLayout) => LayoutEdit, focus: FocusTarget | null) => {
      if (editor === undefined) return;
      const changed = editor.apply(edit);
      if (changed !== null && focus !== null) pendingFocus.current = focus;
    },
    [editor],
  );

  const changeAccountOf: ChangeAccount | undefined =
    freeAccounts === undefined ? undefined : { available: freeAccounts.length > 0, open: (card) => setChanging({ card, open: true }) };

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
          onAdd={() => setAdding(true)}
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
                  focus: (target) => focusIn(frame.current, target),
                  ...(changeAccountOf === undefined ? {} : { changeAccount: changeAccountOf }),
                }
              : null
          }
        />
      )}
      {editing ? (
        <AddCardDialog
          open={adding}
          onOpenChange={setAdding}
          page={page}
          draft={clamped}
          ownsBankAccount={ownsBankAccount}
          {...(freeAccounts === undefined ? {} : { accounts: freeAccounts })}
          onAdd={(type, account) => {
            setAdding(false);
            onEdit((current) => addCard(page, current, type, account), null);
          }}
        />
      ) : null}
      {editing && changing !== null && freeAccounts !== undefined ? (
        <ChangeAccountDialog
          open={changing.open}
          onOpenChange={(open) => setChanging({ ...changing, open })}
          accounts={freeAccounts}
          onPick={(account) => {
            setChanging({ ...changing, open: false });
            onEdit((current) => changeAccount(current, changing.card.id, account, nameOf), null);
          }}
          onClosed={() => focusIn(frame.current, { card: changing.card.id, control: 'menu' })}
        />
      ) : null}
    </div>
  );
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

/** A drag on the wide grid as an edit: the cards in the slots the drop left them in. */
function droppedEdit(items: Layout, id: string, nameOf: NameOf): (draft: CardLayout) => LayoutEdit {
  return (draft) => {
    const cards = toSlots(items, draft.cards);
    const placed = cards.find((card) => card.id === id);
    if (placed === undefined) return { layout: draft, announcement: null };
    return {
      layout: { cards, narrow: narrowOf(cards, draft.narrow) },
      announcement: `${nameOf(placed)} moved to row ${placed.y + 1}, column ${placed.x + 1}.`,
    };
  };
}

/** A drag on one column as an edit: the one-column order the drop left; the wide grid stays as it is. */
function reorderedEdit(items: Layout, id: string, nameOf: NameOf): (draft: CardLayout) => LayoutEdit {
  return (draft) => {
    const order = [...items].sort((a, b) => a.y - b.y).map((item) => item.i);
    const narrow = narrowOf(draft.cards, [...order, ...draft.narrow]);
    const card = draft.cards.find((item) => item.id === id);
    if (card === undefined || narrow.every((item, index) => item === draft.narrow[index])) return { layout: draft, announcement: null };
    return {
      layout: { cards: draft.cards, narrow },
      announcement: `${nameOf(card)} moved to position ${narrow.indexOf(id) + 1} of ${narrow.length}.`,
    };
  };
}

/** A width drag as an edit: the cards in the slots the new width left them in. */
function resizedEdit(items: Layout, id: string, nameOf: NameOf): (draft: CardLayout) => LayoutEdit {
  return (draft) => {
    const cards = toSlots(items, draft.cards);
    const resized = cards.find((card) => card.id === id);
    if (resized === undefined) return { layout: draft, announcement: null };
    return {
      layout: { cards, narrow: narrowOf(cards, draft.narrow) },
      announcement: `${nameOf(resized)} is ${resized.w} of ${gridColumns} columns wide.`,
    };
  };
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

function CardGridBody({ shown, narrow, rendered, edit }: CardGridBodyProps) {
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
    // The negative margin takes back the gap below the last card.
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
  );
}

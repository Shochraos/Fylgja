import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  EllipsisIcon,
  EyeOffIcon,
  FoldHorizontalIcon,
  FoldVerticalIcon,
  GripVerticalIcon,
  type LucideIcon,
  RepeatIcon,
  UnfoldHorizontalIcon,
  UnfoldVerticalIcon,
} from 'lucide-react';
import { type KeyboardEvent, type RefObject, useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { accountCardType } from '@/lib/card-layout/card-types';
import { type Direction, hideCard, type LayoutEdit, moveCard, moveNarrow, resizeCard, stepCard } from '@/lib/card-layout/layout-edits';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { type CardEditing, useCardEditing } from './card-edit';

// A card's controls in edit mode: a dashed frame that marks the card as
// movable, and a bar over the card's header row with its name, the move handle
// (drag the bar, or use the arrow keys on the grip) and the card menu (every
// edit by single taps). The bar covers the whole header row, so no header
// control shows half hidden under it; the content is inert meanwhile.

type Edit = (draft: CardLayout) => LayoutEdit;

interface MenuEntry {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly edit: Edit;
}

const arrowDirections: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/** The menu's groups of entries: moves, widths (wide grid only), size steps. */
function menuGroups(card: LayoutCard, { nameOf, narrow }: CardEditing): MenuEntry[][] {
  const { id } = card;
  const steps: MenuEntry[] = [
    { label: 'Taller', icon: UnfoldVerticalIcon, edit: (draft) => stepCard(draft, id, 1, nameOf) },
    { label: 'Shorter', icon: FoldVerticalIcon, edit: (draft) => stepCard(draft, id, -1, nameOf) },
  ];
  if (narrow) {
    return [
      [
        { label: 'Move up', icon: ArrowUpIcon, edit: (draft) => moveNarrow(draft, id, 'up', nameOf) },
        { label: 'Move down', icon: ArrowDownIcon, edit: (draft) => moveNarrow(draft, id, 'down', nameOf) },
      ],
      steps,
    ];
  }
  return [
    [
      { label: 'Move up', icon: ArrowUpIcon, edit: (draft) => moveCard(draft, id, 'up', nameOf) },
      { label: 'Move down', icon: ArrowDownIcon, edit: (draft) => moveCard(draft, id, 'down', nameOf) },
      { label: 'Move left', icon: ArrowLeftIcon, edit: (draft) => moveCard(draft, id, 'left', nameOf) },
      { label: 'Move right', icon: ArrowRightIcon, edit: (draft) => moveCard(draft, id, 'right', nameOf) },
    ],
    [
      { label: 'Wider', icon: UnfoldHorizontalIcon, edit: (draft) => resizeCard(draft, id, 1, nameOf) },
      { label: 'Narrower', icon: FoldHorizontalIcon, edit: (draft) => resizeCard(draft, id, -1, nameOf) },
    ],
    steps,
  ];
}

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
  const { onEdit, narrow, changeAccount } = editing;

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

  // The menu gives the focus back itself when it closes: to its trigger, or to Add card once the card has gone.
  const run = (edit: Edit) => onEdit(edit, null);
  const groups = menuGroups(card, editing);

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
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`${name} options`} data-layout-control="menu">
              <EllipsisIcon aria-hidden="true" strokeWidth={1.75} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-44"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              editing.focus({ card: card.id, control: 'menu' });
            }}
          >
            {groups.map((entries, index) => (
              <MenuGroup key={entries[0]?.label} separated={index > 0} entries={entries} draft={draft} onRun={run} />
            ))}
            <DropdownMenuSeparator />
            {card.type === accountCardType && changeAccount !== undefined ? (
              <DropdownMenuItem disabled={!changeAccount.available} onSelect={() => changeAccount.open(card)}>
                <RepeatIcon aria-hidden="true" strokeWidth={1.75} />
                Change account
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={() => run((layout) => hideCard(layout, card.id, editing.nameOf))}>
              <EyeOffIcon aria-hidden="true" strokeWidth={1.75} />
              Hide
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div
        aria-hidden="true"
        data-card-frame=""
        className="pointer-events-none absolute inset-0 z-10 rounded-xl border-2 border-dashed border-primary/50"
      />
    </>
  );
}

interface MenuGroupProps {
  readonly entries: readonly MenuEntry[];
  readonly separated: boolean;
  readonly draft: CardLayout;
  readonly onRun: (edit: Edit) => void;
}

/** Entries whose edit would change nothing are disabled, so the menu skips them. */
function MenuGroup({ entries, separated, draft, onRun }: MenuGroupProps) {
  return (
    <>
      {separated ? <DropdownMenuSeparator /> : null}
      {entries.map(({ label, icon: Icon, edit }) => (
        <DropdownMenuItem key={label} disabled={edit(draft).announcement === null} onSelect={() => onRun(edit)}>
          <Icon aria-hidden="true" strokeWidth={1.75} />
          {label}
        </DropdownMenuItem>
      ))}
    </>
  );
}

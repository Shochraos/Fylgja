import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  EllipsisIcon,
  FoldHorizontalIcon,
  FoldVerticalIcon,
  type LucideIcon,
  MoveVerticalIcon,
  RepeatIcon,
  Trash2Icon,
  UnfoldHorizontalIcon,
  UnfoldVerticalIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { boundCardTexts, isBoundType } from '@/lib/card-layout/card-types';
import { changeHeight, deleteCard, type LayoutEdit, moveCard, moveNarrow, resizeCard, setHeight } from '@/lib/card-layout/layout-edits';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { CardEditing } from './card-edit';

// A card's menu in edit mode: every edit by single taps. Entries whose edit
// would change nothing are disabled.

type Edit = (draft: CardLayout) => LayoutEdit;

interface MenuEntry {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly edit: Edit;
}

/**
 * The menu's groups of entries: moves and, on the wide grid only, widths and heights. `contentRows` are the rows that
 * hold all that the card can show; `null` leaves its height as it is.
 */
function menuGroups(card: LayoutCard, { nameOf, narrow }: CardEditing, contentRows: number | null): MenuEntry[][] {
  const { id } = card;
  if (narrow) {
    return [
      [
        { label: 'Move up', icon: ArrowUpIcon, edit: (draft) => moveNarrow(draft, id, 'up', nameOf) },
        { label: 'Move down', icon: ArrowDownIcon, edit: (draft) => moveNarrow(draft, id, 'down', nameOf) },
      ],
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
    [
      { label: 'Taller', icon: UnfoldVerticalIcon, edit: (draft) => changeHeight(draft, id, 1, nameOf) },
      { label: 'Shorter', icon: FoldVerticalIcon, edit: (draft) => changeHeight(draft, id, -1, nameOf) },
      {
        label: 'Fit to content',
        icon: MoveVerticalIcon,
        edit: (draft) => (contentRows === null ? { layout: draft, announcement: null } : setHeight(draft, id, contentRows, nameOf)),
      },
    ],
  ];
}

interface CardMenuProps {
  readonly card: LayoutCard;
  /** The layout being edited, which decides the entries that cannot apply. */
  readonly draft: CardLayout;
  readonly name: string;
  readonly editing: CardEditing;
}

export function CardMenu({ card, draft, name, editing }: CardMenuProps) {
  const { onEdit, changeItem } = editing;
  const { type } = card;
  const trigger = useRef<HTMLButtonElement | null>(null);
  // The menu gives the focus back itself when it closes: to its trigger, or to the toolbar once the card has gone.
  const run = (edit: Edit) => onEdit(edit, null);
  // Measured when the menu opens, so Fit to content is disabled while the card already fits. The menu is controlled,
  // because only then the measurement runs in the event that opens it.
  const [open, setOpen] = useState(false);
  // The same without waiting for a render, for the late focus return of a menu that has closed.
  const isOpen = useRef(false);
  // A card can go while its menu is open, when a new read no longer has its item. Nothing closes the menu then.
  useEffect(
    () => () => {
      isOpen.current = false;
    },
    [],
  );
  const [contentRows, setContentRows] = useState<number | null>(null);
  const onOpenChange = (next: boolean) => {
    isOpen.current = next;
    if (next && !editing.narrow) setContentRows(editing.rowsForContent(card.id));
    setOpen(next);
  };
  const groups = menuGroups(card, editing, contentRows);

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" ref={trigger} aria-label={`${name} options`} data-layout-control="menu">
          <EllipsisIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-44"
        // The trigger opens and closes the menu itself. A menu still animating out after an entry keeps listening for
        // presses outside it, and would otherwise close the menu the trigger has just opened again.
        onPointerDownOutside={(event) => {
          const target = event.detail.originalEvent.target;
          if (target instanceof Node && trigger.current?.contains(target) === true) event.preventDefault();
        }}
        // This comes a moment after the menu has gone. When the menu is open again by then, it has the focus and would
        // close if it lost it.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!isOpen.current) editing.focus({ card: card.id, control: 'menu' });
        }}
      >
        {groups.map((entries, index) => (
          <MenuGroup key={entries[0]?.label} separated={index > 0} entries={entries} draft={draft} onRun={run} />
        ))}
        {isBoundType(type) ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!changeItem.available(type)} onSelect={() => changeItem.open(card.id, type)}>
              <RepeatIcon aria-hidden="true" strokeWidth={1.75} />
              {boundCardTexts[type].change}
            </DropdownMenuItem>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => run((layout) => deleteCard(layout, card.id, editing.nameOf))}>
          <Trash2Icon aria-hidden="true" strokeWidth={1.75} />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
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

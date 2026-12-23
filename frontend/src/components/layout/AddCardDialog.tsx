import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { addableItems, type CardItem, type ItemChoices, pageFull } from '@/lib/card-layout/card-items';
import { type CardTypeInfo, isBoundType, pageCardTypes } from '@/lib/card-layout/card-types';
import type { ViewPage } from '@/lib/view-options';
import type { BoundType, CardLayout } from '../../../../backend/src/preferences/card-layout';
import { ItemPicker } from './ItemPicker';

// The catalogue of a page's card types. A type that may stand on a page once
// and already does shows "On the page" and cannot be chosen; a type the user
// cannot show (no bank account of their own) is left out. A type bound to an
// item opens the item picker next, and is listed only while an item its page
// offers has no card yet and the page holds fewer cards of the type than it may.
// On a full page the dialog says so instead of listing the types.

interface AddCardDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly page: ViewPage;
  readonly draft: CardLayout;
  /** Whether the user owns a bank account: the cards that list its bookings need one. */
  readonly ownsBankAccount: boolean;
  /** The items the page offers per bound type. */
  readonly items: ItemChoices;
  readonly onAdd: (type: string, item?: CardItem) => void;
}

interface Entry {
  readonly type: string;
  readonly info: CardTypeInfo;
  readonly onPage: boolean;
}

function entriesOf(page: ViewPage, draft: CardLayout, ownsBankAccount: boolean, items: ItemChoices): Entry[] {
  const types: Readonly<Record<string, CardTypeInfo>> = pageCardTypes[page];
  return Object.entries(types)
    .filter(
      ([type, info]) => (ownsBankAccount || !info.needsOwnedAccount) && (!isBoundType(type) || addableItems(items, draft, type).length > 0),
    )
    .map(([type, info]) => ({ type, info, onPage: !isBoundType(type) && draft.cards.some((card) => card.type === type) }));
}

export function AddCardDialog({ open, onOpenChange, page, draft, ownsBankAccount, items, onAdd }: AddCardDialogProps) {
  // The type waiting for its item; `null` while the dialog lists the types.
  const [picking, setPicking] = useState<BoundType | null>(null);
  const pickable = picking === null ? [] : addableItems(items, draft, picking);
  const full = pageFull(draft);
  const changeOpen = (next: boolean) => {
    if (!next) setPicking(null);
    onOpenChange(next);
  };
  const add = (type: string, item?: CardItem) => {
    setPicking(null);
    onAdd(type, item);
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {/* Only the full page has a description; the property must be absent for the dialog to point at it. */}
      <DialogContent {...(full ? {} : { 'aria-describedby': undefined })}>
        {full ? (
          <DialogHeader>
            <DialogTitle>Add a card</DialogTitle>
            <DialogDescription>This page is full. Delete a card to add another.</DialogDescription>
          </DialogHeader>
        ) : picking !== null && pickable.length > 0 ? (
          <ItemPicker
            type={picking}
            items={pickable}
            confirmLabel="Add"
            onPick={(item) => add(picking, item)}
            onBack={() => setPicking(null)}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Add a card</DialogTitle>
            </DialogHeader>
            <ul className="flex flex-col gap-1">
              {entriesOf(page, draft, ownsBankAccount, items).map(({ type, info, onPage }) => (
                <li key={type}>
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full justify-between"
                    aria-disabled={onPage}
                    onClick={() => (isBoundType(type) ? setPicking(type) : add(type))}
                  >
                    {info.name}
                    {onPage ? <span className="text-xs font-normal text-muted-foreground">On the page</span> : null}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

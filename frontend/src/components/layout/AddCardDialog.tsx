import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { type CatalogueContext, cardCatalogue } from '@/lib/card-layout/card-catalogue';
import { addableItems, type CardItem, pageFull } from '@/lib/card-layout/card-items';
import { isBoundType } from '@/lib/card-layout/card-types';
import type { BoundType, CardLayout } from '../../../../backend/src/preferences/card-layout';
import { ItemPicker } from './ItemPicker';

// The cards of a page that a layout may take (`card-catalogue.ts`). A card that
// may stand on a page once and already does shows "On the page" and cannot be
// chosen; one bound to an item opens the item picker next. On a full page the
// dialog says so instead of listing the cards.

interface AddCardDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly catalogue: CatalogueContext;
  readonly draft: CardLayout;
  readonly onAdd: (type: string, item?: CardItem) => void;
  /** Where the focus goes once the dialog has closed: Add card may have gone with the last card it offered. */
  readonly onClosed: () => void;
}

export function AddCardDialog({ open, onOpenChange, catalogue, draft, onAdd, onClosed }: AddCardDialogProps) {
  // The type waiting for its item; `null` while the dialog lists the types.
  const [picking, setPicking] = useState<BoundType | null>(null);
  const pickable = picking === null ? [] : addableItems(catalogue.items, draft, picking);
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
      <DialogContent
        {...(full ? {} : { 'aria-describedby': undefined })}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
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
              {cardCatalogue(catalogue, draft).map(({ type, name, onPage }) => (
                <li key={type}>
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full justify-between"
                    aria-disabled={onPage}
                    onClick={() => (isBoundType(type) ? setPicking(type) : add(type))}
                  >
                    {name}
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

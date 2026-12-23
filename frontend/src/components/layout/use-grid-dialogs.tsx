import { type ReactElement, useRef, useState } from 'react';
import { type CatalogueContext, hasCardToAdd } from '@/lib/card-layout/card-catalogue';
import { freeItems } from '@/lib/card-layout/card-items';
import { addCard, changeItem, type NameOf } from '@/lib/card-layout/layout-edits';
import type { BoundType, CardLayout } from '../../../../backend/src/preferences/card-layout';
import { AddCardDialog } from './AddCardDialog';
import { ChangeItemDialog } from './ChangeItemDialog';
import type { CardEditing, ChangeItem, FocusTarget } from './card-edit';

// The card grid's dialogs in edit mode: Add card from the toolbar, and another
// item for a bound card from its menu.

interface GridDialogsOptions {
  /** The page and what decides which cards the user may add to it. */
  readonly catalogue: CatalogueContext;
  /** The draft, clamped. */
  readonly draft: CardLayout;
  readonly nameOf: NameOf;
  readonly onEdit: CardEditing['onEdit'];
  readonly focus: (target: FocusTarget) => void;
}

export interface GridDialogs {
  /** Opens Add card; `null` while no card is left to add. */
  readonly openAdd: (() => void) | null;
  /** Another item for a bound card, for the card menus. */
  readonly changeItem: ChangeItem;
  /** The dialogs, which the grid renders while it is in edit mode. */
  readonly dialogs: ReactElement;
}

interface ChangingCard {
  readonly id: string;
  readonly type: BoundType;
  readonly open: boolean;
}

export function useGridDialogs({ catalogue, draft, nameOf, onEdit, focus }: GridDialogsOptions): GridDialogs {
  const { items } = catalogue;
  const [adding, setAdding] = useState(false);
  // The card added last, whose menu takes the focus when Add card has gone with it.
  const added = useRef<string | null>(null);
  const canAdd = hasCardToAdd(catalogue, draft);
  // The bound card whose item the picker changes; the last one stays, so the focus can go back to its menu.
  const [changing, setChanging] = useState<ChangingCard | null>(null);

  const dialogs = (
    <>
      <AddCardDialog
        open={adding}
        onOpenChange={setAdding}
        catalogue={catalogue}
        draft={draft}
        onAdd={(type, item) => {
          setAdding(false);
          onEdit((current) => {
            const edit = addCard(catalogue.page, current, type, item);
            // A new card heads the one-column order.
            added.current = edit.layout.narrow[0] ?? null;
            return edit;
          }, null);
        }}
        onClosed={() => focus(canAdd ? { card: null, control: 'add' } : { card: added.current, control: 'menu' })}
      />
      {changing === null ? null : (
        <ChangeItemDialog
          open={changing.open}
          onOpenChange={(open) => setChanging({ ...changing, open })}
          type={changing.type}
          // The page's cap on cards of a type limits new cards only, so a card changes its item at the cap too.
          items={freeItems(items, draft, changing.type)}
          onPick={(item) => {
            setChanging({ ...changing, open: false });
            onEdit((current) => changeItem(current, changing.id, item, nameOf), null);
          }}
          onClosed={() => focus({ card: changing.id, control: 'menu' })}
        />
      )}
    </>
  );
  return {
    openAdd: canAdd ? () => setAdding(true) : null,
    changeItem: {
      available: (type) => freeItems(items, draft, type).length > 0,
      open: (id, type) => setChanging({ id, type, open: true }),
    },
    dialogs,
  };
}

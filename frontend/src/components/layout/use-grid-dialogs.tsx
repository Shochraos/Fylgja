import { type ReactElement, useState } from 'react';
import { freeItems, type ItemChoices } from '@/lib/card-layout/card-items';
import { addCard, changeItem, type NameOf } from '@/lib/card-layout/layout-edits';
import type { ViewPage } from '@/lib/view-options';
import type { BoundType, CardLayout } from '../../../../backend/src/preferences/card-layout';
import { AddCardDialog } from './AddCardDialog';
import { ChangeItemDialog } from './ChangeItemDialog';
import type { CardEditing, ChangeItem, FocusTarget } from './card-edit';

// The card grid's dialogs in edit mode: Add card from the toolbar, and another
// item for a bound card from its menu.

interface GridDialogsOptions {
  readonly page: ViewPage;
  /** The draft, clamped. */
  readonly draft: CardLayout;
  readonly ownsBankAccount: boolean;
  readonly nameOf: NameOf;
  /** The items the page offers per bound type. */
  readonly items: ItemChoices;
  readonly onEdit: CardEditing['onEdit'];
  readonly focus: (target: FocusTarget) => void;
}

export interface GridDialogs {
  /** Opens Add card. */
  readonly openAdd: () => void;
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

export function useGridDialogs({ page, draft, ownsBankAccount, nameOf, items, onEdit, focus }: GridDialogsOptions): GridDialogs {
  const [adding, setAdding] = useState(false);
  // The bound card whose item the picker changes; the last one stays, so the focus can go back to its menu.
  const [changing, setChanging] = useState<ChangingCard | null>(null);

  const dialogs = (
    <>
      <AddCardDialog
        open={adding}
        onOpenChange={setAdding}
        page={page}
        draft={draft}
        ownsBankAccount={ownsBankAccount}
        items={items}
        onAdd={(type, item) => {
          setAdding(false);
          onEdit((current) => addCard(page, current, type, item), null);
        }}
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
    openAdd: () => setAdding(true),
    changeItem: {
      available: (type) => freeItems(items, draft, type).length > 0,
      open: (id, type) => setChanging({ id, type, open: true }),
    },
    dialogs,
  };
}

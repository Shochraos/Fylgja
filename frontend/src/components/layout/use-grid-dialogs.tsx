import { type ReactElement, useState } from 'react';
import { addCard, changeAccount, type NameOf, roomForAccountCard } from '@/lib/card-layout/layout-edits';
import type { ViewPage } from '@/lib/view-options';
import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { AccountChoice } from './AccountPicker';
import { AddCardDialog } from './AddCardDialog';
import { ChangeAccountDialog } from './ChangeAccountDialog';
import type { CardEditing, ChangeAccount, FocusTarget } from './card-edit';

// The card grid's dialogs in edit mode: Add card from the toolbar, and Change
// account from an Account card's menu.

interface GridDialogsOptions {
  readonly page: ViewPage;
  /** The draft, clamped. */
  readonly draft: CardLayout;
  readonly ownsBankAccount: boolean;
  readonly nameOf: NameOf;
  /** The accounts the page offers Account cards for. */
  readonly accounts: readonly AccountChoice[] | undefined;
  readonly onEdit: CardEditing['onEdit'];
  readonly focus: (target: FocusTarget) => void;
}

export interface GridDialogs {
  /** Opens Add card. */
  readonly openAdd: () => void;
  /** Change account for the card menus; `undefined` on a page that offers no Account cards. */
  readonly changeAccount: ChangeAccount | undefined;
  /** The dialogs, which the grid renders while it is in edit mode. */
  readonly dialogs: ReactElement;
}

export function useGridDialogs({ page, draft, ownsBankAccount, nameOf, accounts, onEdit, focus }: GridDialogsOptions): GridDialogs {
  const [adding, setAdding] = useState(false);
  // The Account card whose account the picker changes; the last one stays, so the focus can go back to its menu.
  const [changing, setChanging] = useState<{ readonly card: LayoutCard; readonly open: boolean } | null>(null);
  // An account goes on one Account card at most: the picker offers those no card of the draft shows.
  const freeAccounts = accounts?.filter((account) => !draft.cards.some((card) => card.account === account.id));
  // Add card offers a new Account card only below the page's cap; Change account works at the cap too.
  const addableAccounts = roomForAccountCard(draft) ? freeAccounts : [];

  const changeAccountOf: ChangeAccount | undefined =
    freeAccounts === undefined ? undefined : { available: freeAccounts.length > 0, open: (card) => setChanging({ card, open: true }) };

  const dialogs = (
    <>
      <AddCardDialog
        open={adding}
        onOpenChange={setAdding}
        page={page}
        draft={draft}
        ownsBankAccount={ownsBankAccount}
        {...(addableAccounts === undefined ? {} : { accounts: addableAccounts })}
        onAdd={(type, account) => {
          setAdding(false);
          onEdit((current) => addCard(page, current, type, account), null);
        }}
      />
      {changing !== null && freeAccounts !== undefined ? (
        <ChangeAccountDialog
          open={changing.open}
          onOpenChange={(open) => setChanging({ ...changing, open })}
          accounts={freeAccounts}
          onPick={(account) => {
            setChanging({ ...changing, open: false });
            onEdit((current) => changeAccount(current, changing.card.id, account, nameOf), null);
          }}
          onClosed={() => focus({ card: changing.card.id, control: 'menu' })}
        />
      ) : null}
    </>
  );
  return { openAdd: () => setAdding(true), changeAccount: changeAccountOf, dialogs };
}

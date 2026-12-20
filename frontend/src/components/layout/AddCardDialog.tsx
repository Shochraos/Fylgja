import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { accountCardType, type CardTypeInfo, pageCardTypes } from '@/lib/card-layout/card-types';
import type { CardAccount } from '@/lib/card-layout/layout-edits';
import type { ViewPage } from '@/lib/view-options';
import type { CardLayout } from '../../../../backend/src/preferences/card-layout';
import { type AccountChoice, AccountPicker } from './AccountPicker';

// The catalogue of a page's card types. A type that may stand on a page once
// and already does shows "On the page" and cannot be chosen; a type the user
// cannot show (no bank account of their own) is left out. The Account card
// opens the account picker next, and is listed only while an account its page
// offers has no card yet and the page holds fewer Account cards than it may.

interface AddCardDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly page: ViewPage;
  readonly draft: CardLayout;
  /** Whether the user owns a bank account: the cards that list its bookings need one. */
  readonly ownsBankAccount: boolean;
  /** The accounts a new Account card may show: the page's offer less those on a card, none at the cap; none, and Account is not listed. */
  readonly accounts?: readonly AccountChoice[];
  readonly onAdd: (type: string, account?: CardAccount) => void;
}

interface Entry {
  readonly type: string;
  readonly info: CardTypeInfo;
  readonly onPage: boolean;
}

function entriesOf(page: ViewPage, draft: CardLayout, ownsBankAccount: boolean, withAccounts: boolean): Entry[] {
  const types: Readonly<Record<string, CardTypeInfo>> = pageCardTypes[page];
  return Object.entries(types)
    .filter(([type, info]) => (ownsBankAccount || !info.needsOwnedAccount) && (type !== accountCardType || withAccounts))
    .map(([type, info]) => ({ type, info, onPage: info.single && draft.cards.some((card) => card.type === type) }));
}

export function AddCardDialog({ open, onOpenChange, page, draft, ownsBankAccount, accounts = [], onAdd }: AddCardDialogProps) {
  // The type waiting for its account; `null` while the dialog lists the types.
  const [picking, setPicking] = useState<string | null>(null);
  const changeOpen = (next: boolean) => {
    if (!next) setPicking(null);
    onOpenChange(next);
  };
  const add = (type: string, account?: CardAccount) => {
    setPicking(null);
    onAdd(type, account);
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent aria-describedby={undefined}>
        {picking !== null && accounts.length > 0 ? (
          <AccountPicker
            accounts={accounts}
            confirmLabel="Add"
            onPick={(account) => add(picking, account)}
            onBack={() => setPicking(null)}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Add a card</DialogTitle>
            </DialogHeader>
            <ul className="flex flex-col gap-1">
              {entriesOf(page, draft, ownsBankAccount, accounts.length > 0).map(({ type, info, onPage }) => (
                <li key={type}>
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full justify-between"
                    aria-disabled={onPage}
                    onClick={() => (info.single ? add(type) : setPicking(type))}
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

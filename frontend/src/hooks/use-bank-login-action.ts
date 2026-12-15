import { useState } from 'react';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type PrimaryAction, primaryActionOf } from '@/lib/bank-login-action';
import { useRecoverBankLogin, useSyncNow } from '@/lib/bank-login-actions';
import type { BankLogin } from '@/lib/sync-state';

// What one bank login's actions do wherever the login is shown (the Banks and
// sync tab's row, the dashboard's bank group): its primary action, whether a
// request runs, the failure to show, Recover turning into the sign-in dialog,
// and which of its dialogs is open.

export type RowDialog = 'signIn' | 'credentials' | 'automaticSync' | 'rename' | 'remove';

export type RowAction = Exclude<PrimaryAction, 'none'>;

/** The primary button's label, and while its request runs, the running action's; the dialogs' actions never run here. */
export const primaryLabels: Readonly<Record<RowAction, { readonly idle: string; readonly busy: string }>> = {
  signIn: { idle: 'Sign in to ING', busy: 'Sign in to ING' },
  addLogin: { idle: 'Add login', busy: 'Add login' },
  recover: { idle: 'Recover', busy: 'Recovering' },
  syncNow: { idle: 'Sync now', busy: 'Starting sync' },
  chooseAccounts: { idle: 'Choose accounts', busy: 'Starting listing' },
};

/** The login's Choose accounts flow, which the page that shows the login owns (`useChooseAccounts`). */
export interface LoginListing {
  /** Whether a listing start is in flight for this login. */
  readonly pending: boolean;
  /** The message of a listing start that failed for this login. */
  readonly failure: string | undefined;
  /** Drops that failure: a later run of the login starts. */
  readonly clearFailure: () => void;
  /** Starts a listing of the login, then opens the choice. */
  readonly chooseAccounts: (loginId: string) => void;
}

export interface BankLoginAction {
  readonly action: PrimaryAction;
  readonly busy: boolean;
  readonly pending: Readonly<Record<RowAction, boolean>>;
  readonly failure: string | undefined;
  readonly run: Readonly<Record<RowAction, () => void>>;
  readonly syncNow: () => void;
  readonly chooseAccounts: () => void;
  readonly dialog: RowDialog | null;
  readonly recovered: boolean;
  readonly openDialog: (next: RowDialog | null) => void;
  readonly dialogProps: (kind: RowDialog) => { login: BankLogin; open: boolean; onOpenChange: (open: boolean) => void };
}

export function useBankLoginAction(login: BankLogin, listing: LoginListing): BankLoginAction {
  const [dialog, setDialog] = useState<RowDialog | null>(null);
  const [recovered, setRecovered] = useState(false);
  const sync = useSyncNow();
  const recover = useRecoverBankLogin();

  const action = primaryActionOf(login);
  const busy = sync.isPending || recover.isPending || listing.pending;
  const pending: Readonly<Record<RowAction, boolean>> = {
    signIn: false,
    addLogin: false,
    recover: recover.isPending,
    syncNow: sync.isPending,
    chooseAccounts: listing.pending,
  };
  const ownFailure = sync.isError ? sync.error : recover.isError ? recover.error : undefined;
  const failure = ownFailure === undefined ? listing.failure : messageFor(reasonOf(ownFailure));

  const syncNow = () => {
    recover.reset();
    listing.clearFailure();
    sync.mutate(login.id);
  };
  const chooseAccounts = () => {
    sync.reset();
    recover.reset();
    listing.chooseAccounts(login.id);
  };
  const run: Readonly<Record<RowAction, () => void>> = {
    signIn: () => setDialog('signIn'),
    addLogin: () => setDialog('credentials'),
    recover: () => {
      sync.reset();
      listing.clearFailure();
      recover.mutate(login.id, {
        onSuccess: (result) => {
          if (result !== 'recovered') return;
          setRecovered(true);
          setDialog('signIn');
        },
      });
    },
    syncNow,
    chooseAccounts,
  };
  const openDialog = (next: RowDialog | null) => {
    if (next === null) setRecovered(false);
    setDialog(next);
  };
  const dialogProps = (kind: RowDialog) => ({
    login,
    open: dialog === kind,
    onOpenChange: (open: boolean) => openDialog(open ? kind : null),
  });

  return { action, busy, pending, failure, run, syncNow, chooseAccounts, dialog, recovered, openDialog, dialogProps };
}

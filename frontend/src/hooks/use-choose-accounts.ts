import { useState } from 'react';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useStartListing } from '@/lib/bank-login-actions';
import { useBankLogins } from '@/lib/bank-logins';
import type { BankLogin } from '@/lib/sync-state';

// The Choose accounts flow of a page that shows bank logins: start a fresh
// listing of a login, then open the choice for it once the listing runs. The
// page renders `ChooseAccountsDialog` with `dialog`.

export interface ChooseAccounts {
  /** Starts a listing of the login and opens the choice once it runs (ruling 9: always a fresh listing). */
  chooseAccounts(loginId: string): void;
  /** Whether that listing start is in flight for the login. */
  pendingFor(loginId: string): boolean;
  /** The message of a listing start that failed for the login. */
  failureOf(loginId: string): string | undefined;
  /** Drops that failure; a listing start still under way is kept. */
  clearFailureOf(loginId: string): void;
  /** The props of the page's `ChooseAccountsDialog`. */
  readonly dialog: { readonly login: BankLogin | undefined; readonly open: boolean; onOpenChange(open: boolean): void };
}

export function useChooseAccounts(): ChooseAccounts {
  const logins = useBankLogins();
  const listing = useStartListing();
  const [choosingFor, setChoosingFor] = useState<string | null>(null);

  const chooseAccounts = (loginId: string) => listing.mutate(loginId, { onSuccess: () => setChoosingFor(loginId) });
  const pendingFor = (loginId: string) => listing.isPending && listing.variables === loginId;
  const failureOf = (loginId: string) =>
    listing.isError && listing.variables === loginId ? messageFor(reasonOf(listing.error)) : undefined;
  // A later run of the login makes the failed listing start old news. Only a failure is
  // cleared: a reset drops a listing start still under way and the dialog it opens.
  const clearFailureOf = (loginId: string) => {
    if (listing.isError && listing.variables === loginId) listing.reset();
  };
  const choosing = logins.data?.find(({ id }) => id === choosingFor);

  return {
    chooseAccounts,
    pendingFor,
    failureOf,
    clearFailureOf,
    dialog: {
      login: choosing,
      open: choosing !== undefined,
      onOpenChange: (open) => {
        if (!open) setChoosingFor(null);
      },
    },
  };
}

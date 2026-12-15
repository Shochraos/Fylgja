import { PlusIcon } from 'lucide-react';
import { useCallback, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardDescription, CardHeader } from '@/components/ui/card';
import { FocusReturnContext } from '@/hooks/focus-return';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useStartListing } from '@/lib/bank-login-actions';
import { useBankLogins } from '@/lib/bank-logins';
import { useManualAccounts } from '@/lib/manual-banks';
import { AddBankDialog } from './AddBankDialog';
import { AddManualBankDialog } from './AddManualBankDialog';
import { BankConnectionList } from './BankConnectionList';
import { BankLoginRow } from './BankLoginRow';
import { ChooseAccountsDialog } from './ChooseAccountsDialog';

/**
 * Settings → Banks and sync → Bank connections: every bank login with its sync
 * state and actions, then every manual bank, with "Add bank" and "Add manual
 * bank". The logins poll every 2 s while a run is going (`useBankLogins`), so
 * rows and Choose accounts follow their runs.
 */
export function BankConnections() {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // A dialog whose opener left (a removed row, a busy button) hands focus to the card's heading.
  const focusHeading = useCallback(() => heading.current?.focus(), []);
  const logins = useBankLogins();
  const manual = useManualAccounts();
  const listing = useStartListing();
  const [adding, setAdding] = useState<'bank' | 'manualBank' | null>(null);
  const [choosingFor, setChoosingFor] = useState<string | null>(null);

  // Choose accounts always starts a fresh listing first (ruling 9) and opens once it runs.
  const chooseAccounts = (loginId: string) => listing.mutate(loginId, { onSuccess: () => setChoosingFor(loginId) });
  const listingFailureOf = (loginId: string) =>
    listing.isError && listing.variables === loginId ? messageFor(reasonOf(listing.error)) : undefined;
  // A later run of the login makes the failed listing start old news. Only a failure is
  // cleared: a reset drops a listing start still under way and the dialog it opens.
  const clearListingFailureOf = (loginId: string) => {
    if (listing.isError && listing.variables === loginId) listing.reset();
  };
  const choosing = logins.data?.find(({ id }) => id === choosingFor);
  const adder = (kind: 'bank' | 'manualBank') => ({
    open: adding === kind,
    onOpenChange: (open: boolean) => setAdding(open ? kind : null),
  });

  const addBank = (
    <Button type="button" size="sm" onClick={() => setAdding('bank')}>
      <PlusIcon aria-hidden="true" strokeWidth={1.75} />
      Add bank
    </Button>
  );

  return (
    <FocusReturnContext value={focusHeading}>
      <section aria-labelledby={headingId}>
        <Card>
          <CardHeader>
            <h2 id={headingId} ref={heading} tabIndex={-1} className="text-base leading-snug font-semibold outline-none">
              Bank connections
            </h2>
            <CardDescription>Read-only. Finance Tracker cannot make payments.</CardDescription>
            {/* On a phone the two buttons take their own line under the description. */}
            <CardAction className="@max-md/main:col-span-full @max-md/main:col-start-1 @max-md/main:row-span-1 @max-md/main:row-start-3 @max-md/main:mt-3 @max-md/main:justify-self-start">
              <div className="flex flex-wrap gap-2 @md/main:justify-end">
                <Button type="button" size="sm" variant="outline" onClick={() => setAdding('manualBank')}>
                  <PlusIcon aria-hidden="true" strokeWidth={1.75} />
                  Add manual bank
                </Button>
                {addBank}
              </div>
            </CardAction>
          </CardHeader>
          <BankConnectionList
            logins={logins}
            manual={manual}
            addBank={addBank}
            renderLogin={(login) => (
              <BankLoginRow
                key={login.id}
                login={login}
                onChooseAccounts={chooseAccounts}
                listingPending={listing.isPending && listing.variables === login.id}
                listingFailure={listingFailureOf(login.id)}
                onClearListingFailure={() => clearListingFailureOf(login.id)}
              />
            )}
          />
        </Card>
        <AddBankDialog {...adder('bank')} onAdded={(login) => chooseAccounts(login.id)} />
        <AddManualBankDialog {...adder('manualBank')} />
        <ChooseAccountsDialog
          login={choosing}
          open={choosing !== undefined}
          onOpenChange={(open) => {
            if (!open) setChoosingFor(null);
          }}
        />
      </section>
    </FocusReturnContext>
  );
}

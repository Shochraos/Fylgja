import { LandmarkIcon, PlusIcon } from 'lucide-react';
import { type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { EmptyState } from '@/components/states/EmptyState';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardDescription, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { FocusReturnContext } from '@/hooks/focus-return';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useStartListing } from '@/lib/bank-login-actions';
import { useBankLogins } from '@/lib/bank-logins';
import type { BankLogin } from '@/lib/sync-state';
import { AddBankDialog } from './AddBankDialog';
import { BankLoginRow } from './BankLoginRow';

interface BankConnectionsProps {
  /** Opens the choice of tracked accounts once a listing of the login has started. */
  readonly openChooseAccounts?: (loginId: string) => void;
}

const noChoice = () => {};

/**
 * Settings → Banks and sync → Bank connections: every bank login with its sync
 * state and actions, and "Add bank". The list polls every 2 s while a run is
 * going (`useBankLogins`), so rows follow their runs.
 */
export function BankConnections({ openChooseAccounts = noChoice }: BankConnectionsProps) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // A dialog whose opener left (a removed row, a busy button) hands focus to the card's heading.
  const focusHeading = useCallback(() => heading.current?.focus(), []);
  const logins = useBankLogins();
  const listing = useStartListing();
  const [adding, setAdding] = useState(false);

  // Choose accounts always reads a fresh listing first (ruling 9).
  const chooseAccounts = (loginId: string) => listing.mutate(loginId, { onSuccess: () => openChooseAccounts(loginId) });
  const listingFailureOf = (loginId: string) =>
    listing.isError && listing.variables === loginId ? messageFor(reasonOf(listing.error)) : undefined;

  const addBank = (
    <Button type="button" size="sm" onClick={() => setAdding(true)}>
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
            <CardAction>{addBank}</CardAction>
          </CardHeader>
          <BankLoginList
            logins={logins.data}
            failed={logins.isError}
            error={logins.error}
            retry={() => void logins.refetch()}
            addBank={addBank}
            renderRow={(login) => (
              <BankLoginRow
                key={login.id}
                login={login}
                onChooseAccounts={chooseAccounts}
                listingPending={listing.isPending && listing.variables === login.id}
                listingFailure={listingFailureOf(login.id)}
              />
            )}
          />
        </Card>
        <AddBankDialog open={adding} onOpenChange={setAdding} onAdded={(login) => chooseAccounts(login.id)} />
      </section>
    </FocusReturnContext>
  );
}

interface BankLoginListProps {
  readonly logins: readonly BankLogin[] | undefined;
  readonly failed: boolean;
  readonly error: unknown;
  readonly retry: () => void;
  readonly addBank: ReactNode;
  readonly renderRow: (login: BankLogin) => ReactNode;
}

/** The card's body: the rows, or while they load, failed or are none, what stands in for them. */
function BankLoginList({ logins, failed, error, retry, addBank, renderRow }: BankLoginListProps) {
  if (logins === undefined) {
    if (failed) {
      return (
        <div className="px-5">
          <ErrorAlert title="Bank connections could not be loaded" message={messageFor(reasonOf(error))} onRetry={retry} />
        </div>
      );
    }
    return (
      <div role="status" aria-label="Bank connections, loading" className="flex flex-col gap-3 px-5">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }
  if (logins.length === 0) {
    return (
      <EmptyState
        icon={LandmarkIcon}
        title="No bank connected yet"
        description="Add your bank to see your balances and transactions here. Finance Tracker only reads them."
        action={addBank}
      />
    );
  }
  return <ul className="flex flex-col divide-y px-2">{logins.map(renderRow)}</ul>;
}

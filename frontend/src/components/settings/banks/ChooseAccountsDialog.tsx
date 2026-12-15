import { FailureAlert } from '@/components/auth/FailureAlert';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useBankListing } from '@/lib/bank-listing';
import { useStartListing } from '@/lib/bank-login-actions';
import { listingOutcomeOf } from '@/lib/listing-outcome';
import type { BankLogin } from '@/lib/sync-state';
import { ListingEntryRow } from './ListingEntryRow';

interface ChooseAccountsDialogProps {
  /** The login whose listing was just started; `undefined` once it is gone. */
  readonly login: BankLogin | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * "Choose accounts": waits for the listing the opener started (the logins poll
 * every 2 s while it runs), then shows what ING listed with a checkbox each.
 */
export function ChooseAccountsDialog({ login, open, onOpenChange }: ChooseAccountsDialogProps) {
  return (
    <Dialog open={open && login !== undefined} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">{login === undefined ? null : <ChooseAccounts login={login} />}</DialogContent>
    </Dialog>
  );
}

function ChooseAccounts({ login }: { readonly login: BankLogin }) {
  const restart = useStartListing();
  const outcome = listingOutcomeOf(login);

  const body = () => {
    if (login.run !== null) return <ListingProgress kind={login.run.kind} />;
    if (outcome.kind === 'notListed') {
      return (
        <div className="flex flex-col items-start gap-3">
          <FailureAlert message={outcome.message} />
          <Button type="button" variant="outline" aria-disabled={restart.isPending} onClick={() => restart.mutate(login.id)}>
            {restart.isPending ? <Spinner aria-hidden="true" /> : null}
            {restart.isPending ? 'Starting' : 'Try again'}
          </Button>
        </div>
      );
    }
    return <ListingEntries login={login} />;
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Choose accounts</DialogTitle>
        <DialogDescription>Tick what Finance Tracker should sync for {login.label}.</DialogDescription>
      </DialogHeader>
      {body()}
      {restart.isError ? <FailureAlert message={messageFor(reasonOf(restart.error))} /> : null}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button">Done</Button>
        </DialogClose>
      </DialogFooter>
    </div>
  );
}

function ListingProgress({ kind }: { readonly kind: 'sync' | 'listing' }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-lg bg-muted/50 p-4 text-sm">
      <Spinner aria-hidden="true" />
      {kind === 'listing'
        ? 'Asking ING for your accounts. This takes a moment.'
        : 'This bank is syncing. The list shows once it has finished.'}
    </div>
  );
}

function ListingEntries({ login }: { readonly login: BankLogin }) {
  const listing = useBankListing(login.id, login.lastRun?.startedAt ?? null, true);
  if (listing.isPending) {
    return (
      <div aria-hidden="true" className="flex flex-col gap-3">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }
  if (listing.isError) {
    return (
      <ErrorAlert
        title="The list could not be loaded"
        message={messageFor(reasonOf(listing.error))}
        onRetry={() => void listing.refetch()}
      />
    );
  }
  if (listing.data.entries.length === 0) {
    return <p className="text-sm text-muted-foreground">ING listed no accounts or depots for this login.</p>;
  }
  return (
    <ul className="-my-3 flex flex-col divide-y">
      {listing.data.entries.map((entry) => (
        <ListingEntryRow key={`${entry.entryKind}-${entry.iban ?? entry.depotNumber ?? entry.position}`} login={login} entry={entry} />
      ))}
    </ul>
  );
}

import { useState } from 'react';
import { OptionSwitch } from '@/components/dashboard/DashboardPanel';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type CategorySorting, useCategorySorting, useSortingSwitch, useSortOlderBookings } from '@/lib/category-sorting';
import { useOverview } from '@/lib/dashboard-reads';
import { ownsBankAccount } from '@/lib/owned-bank-accounts';

// The panel's automatic categories, for a user with a bank account of their
// own: the switch for new bookings, what the model still needs, and the run
// over older bookings behind a confirmation. The page follows the run.

export function AutomaticCategories() {
  // The page reads the overview with these buckets already.
  const overview = useOverview({ investments: true, liabilities: true }).data;
  if (overview === undefined || !ownsBankAccount(overview)) return null;
  return (
    <PagePanelSection title="Automatic categories">
      <SortingState />
    </PagePanelSection>
  );
}

function SortingState() {
  const sorting = useCategorySorting();
  if (sorting.data !== undefined) return <SortingSettings sorting={sorting.data} />;
  if (sorting.isError)
    return (
      <ErrorAlert
        title="Automatic categories could not be loaded"
        message={messageFor(reasonOf(sorting.error))}
        onRetry={() => void sorting.refetch()}
      />
    );
  return (
    <div role="status" aria-busy="true" aria-label="Automatic categories, loading" className="flex flex-col gap-3">
      <Skeleton className="h-5 w-full" />
      <Skeleton className="h-8 w-40" />
    </div>
  );
}

function SortingSettings({ sorting }: { readonly sorting: CategorySorting }) {
  const { change, shown } = useSortingSwitch();
  const enabled = shown ?? sorting.enabled;
  const { payees, neededPayees, model, running } = sorting;
  return (
    <>
      <OptionSwitch label="Sort new bookings" checked={enabled} inactive={false} onChange={change} />
      {payees < neededPayees ? (
        <p className="text-sm text-muted-foreground tabular-nums">
          {payees} of {neededPayees} payees sorted
        </p>
      ) : null}
      {model === 'unavailable' ? <p className="text-sm text-muted-foreground">Suggestions are not available</p> : null}
      {enabled ? <SortOlderBookings running={running} /> : null}
    </>
  );
}

function SortOlderBookings({ running }: { readonly running: boolean }) {
  const [open, setOpen] = useState(false);
  const { ask, asking } = useSortOlderBookings();
  const busy = running || asking;
  return (
    <>
      <Button type="button" variant="outline" size="sm" className="self-start" aria-disabled={busy} onClick={() => setOpen(true)}>
        {busy ? <Spinner aria-hidden="true" /> : null}
        {busy ? 'Sorting older bookings' : 'Sort older bookings'}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sort older bookings</AlertDialogTitle>
            <AlertDialogDescription>Fylgja sorts bookings without a category, also from past months.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={ask}>Sort</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

import { FailureAlert } from '@/components/auth/FailureAlert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import type { TrackedItem } from '@/lib/listing-entry';
import { useUntrackItem } from '@/lib/tracked-items';

interface UntrackDialogProps {
  readonly loginId: string;
  /** The item to stop tracking; `null` keeps the dialog closed. */
  readonly item: TrackedItem | null;
  readonly onOpenChange: (open: boolean) => void;
}

const consequences: Readonly<Record<TrackedItem['kind'], string>> = {
  account:
    'If you are its last owner, Finance Tracker deletes this account with all its bookings, balances and history. If someone else co-owns it, it stays with them and only your access and your categories go. This cannot be undone.',
  depot: 'Finance Tracker deletes this depot with all its snapshots, also for anyone you shared it with. This cannot be undone.',
};

/** Asks before tracking stops and says what goes with it (`DELETE /api/accounts/:id` or `/api/depots/:id`). */
export function UntrackDialog({ loginId, item, onOpenChange }: UntrackDialogProps) {
  return (
    <AlertDialog open={item !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        {item === null ? null : <UntrackConfirmation loginId={loginId} item={item} onDone={() => onOpenChange(false)} />}
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface UntrackConfirmationProps {
  readonly loginId: string;
  readonly item: TrackedItem;
  readonly onDone: () => void;
}

function UntrackConfirmation({ loginId, item, onDone }: UntrackConfirmationProps) {
  const untrack = useUntrackItem();
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Stop tracking {item.displayName}?</AlertDialogTitle>
        <AlertDialogDescription>{consequences[item.kind]}</AlertDialogDescription>
      </AlertDialogHeader>
      {untrack.isError ? <FailureAlert message={messageFor(reasonOf(untrack.error))} /> : null}
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        {/* A plain button: the dialog stays open while the request runs and when it fails. */}
        <Button
          type="button"
          variant="destructive"
          aria-disabled={untrack.isPending}
          onClick={() => untrack.mutate({ loginId, itemKind: item.kind, itemId: item.id }, { onSuccess: onDone })}
        >
          {untrack.isPending ? <Spinner aria-hidden="true" /> : null}
          {untrack.isPending ? 'Stopping' : 'Stop tracking'}
        </Button>
      </AlertDialogFooter>
    </>
  );
}

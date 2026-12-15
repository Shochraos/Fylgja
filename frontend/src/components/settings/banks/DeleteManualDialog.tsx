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
import { type ManualAccount, type ManualBank, useDeleteManualAccount, useDeleteManualBank } from '@/lib/manual-banks';

/** A manual bank with the accounts that go with it, or one manual account. */
export type ManualDeletion =
  | { readonly kind: 'bank'; readonly bank: ManualBank; readonly accounts: readonly ManualAccount[] }
  | { readonly kind: 'account'; readonly account: ManualAccount };

interface DeleteManualDialogProps {
  readonly target: ManualDeletion;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** Asks before a manual bank or account is deleted and names the balances that go with it. */
export function DeleteManualDialog({ target, open, onOpenChange }: DeleteManualDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <DeleteConfirmation target={target} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

function consequenceOf(target: ManualDeletion): string {
  if (target.kind === 'account') {
    return 'This deletes the account and every balance entered for it, also for anyone you shared it with. This cannot be undone.';
  }
  const names = target.accounts.map(({ displayName }) => displayName);
  if (names.length === 0) return 'This deletes the manual bank. It has no accounts. This cannot be undone.';
  const list = new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
  const them = names.length === 1 ? 'it' : 'them';
  return `This deletes the manual bank with ${list} and every balance entered for ${them}, also for anyone you shared ${them} with. This cannot be undone.`;
}

function DeleteConfirmation({ target }: { readonly target: ManualDeletion }) {
  const deleteBank = useDeleteManualBank();
  const deleteAccount = useDeleteManualAccount();
  const pending = deleteBank.isPending || deleteAccount.isPending;
  const failed = deleteBank.isError ? deleteBank.error : deleteAccount.isError ? deleteAccount.error : undefined;
  const name = target.kind === 'bank' ? target.bank.name : target.account.displayName;
  const confirm = () => (target.kind === 'bank' ? deleteBank.mutate(target.bank.id) : deleteAccount.mutate(target.account.id));

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
        <AlertDialogDescription>{consequenceOf(target)}</AlertDialogDescription>
      </AlertDialogHeader>
      {failed === undefined ? null : <FailureAlert message={messageFor(reasonOf(failed))} />}
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        {/* A plain button: the dialog stays open while the deletion runs and when it fails. Success removes the row and this dialog with it. */}
        <Button type="button" variant="destructive" aria-disabled={pending} onClick={confirm}>
          {pending ? <Spinner aria-hidden="true" /> : null}
          {pending ? 'Deleting' : target.kind === 'bank' ? 'Delete bank' : 'Delete account'}
        </Button>
      </AlertDialogFooter>
    </>
  );
}

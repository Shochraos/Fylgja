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
import { useRemoveBankLogin } from '@/lib/bank-login-actions';
import type { BankLogin } from '@/lib/sync-state';

interface RemoveBankDialogProps {
  readonly login: BankLogin;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** "Remove bank": asks first and names what the deletion takes with it (`DELETE /api/bank-logins/:id`). */
export function RemoveBankDialog({ login, open, onOpenChange }: RemoveBankDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <RemoveBankConfirmation login={login} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RemoveBankConfirmation({ login }: { readonly login: BankLogin }) {
  const remove = useRemoveBankLogin();
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Remove {login.label}?</AlertDialogTitle>
        <AlertDialogDescription>
          This deletes the login name and PIN stored for it, its depots, and the accounts only you own, with all their history. Joint
          accounts stay with their co-owners. This cannot be undone.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {remove.isError ? <FailureAlert message={messageFor(reasonOf(remove.error))} /> : null}
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        {/* A plain button: the dialog stays open while the deletion runs and when it fails. Success removes the row and this dialog with it. */}
        <Button type="button" variant="destructive" aria-disabled={remove.isPending} onClick={() => remove.mutate(login.id)}>
          {remove.isPending ? <Spinner aria-hidden="true" /> : null}
          {remove.isPending ? 'Removing' : 'Remove bank'}
        </Button>
      </AlertDialogFooter>
    </>
  );
}

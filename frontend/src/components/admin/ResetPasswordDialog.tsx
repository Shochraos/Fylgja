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
import { type AdminUser, useResetPassword } from '@/lib/admin-users';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { CopyButton } from './CopyButton';

interface ResetPasswordDialogProps {
  readonly user: AdminUser;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * "Reset password": asks first, then shows the temporary password once. It
 * lives only in the reset's answer, which closing the dialog drops
 * (`gcTime: 0`), so it never shows again.
 */
export function ResetPasswordDialog({ user, open, onOpenChange }: ResetPasswordDialogProps) {
  const reset = useResetPassword();
  const temporaryPassword = reset.data;
  const close = () => {
    reset.reset();
    onOpenChange(false);
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
    >
      <AlertDialogContent>
        {temporaryPassword === undefined ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>Reset {user.displayName}'s password?</AlertDialogTitle>
              <AlertDialogDescription>
                Their password stops working and they are signed out everywhere. They choose a new one at their next sign-in.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {reset.isError ? <FailureAlert message={messageFor(reasonOf(reset.error))} /> : null}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button type="button" aria-disabled={reset.isPending} onClick={() => reset.mutate(user.id)}>
                {reset.isPending ? <Spinner aria-hidden="true" /> : null}
                {reset.isPending ? 'Resetting' : 'Reset password'}
              </Button>
            </AlertDialogFooter>
          </>
        ) : (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>Temporary password for {user.displayName}</AlertDialogTitle>
              <AlertDialogDescription>Give it to them. It is shown only now.</AlertDialogDescription>
            </AlertDialogHeader>
            <div className="flex items-center gap-2 rounded-md border bg-muted px-3 py-2">
              <code className="min-w-0 flex-1 font-mono text-sm break-all select-all">{temporaryPassword}</code>
              <CopyButton text={temporaryPassword} label="temporary password" />
            </div>
            <AlertDialogFooter>
              <Button type="button" onClick={() => close()}>
                Done
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

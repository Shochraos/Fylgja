import { useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useSaveAdminSettings } from '@/lib/admin-settings';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';

/**
 * "Turn off" single sign-on, after a confirmation that says who can no longer
 * sign in. Once the settings show it off, the card drops this button and its
 * dialog, so success needs no handling here.
 */
export function TurnOffSignOnDialog() {
  const [open, setOpen] = useState(false);
  const save = useSaveAdminSettings();
  const openChange = (next: boolean) => {
    if (!next) save.reset();
    setOpen(next);
  };
  return (
    <AlertDialog open={open} onOpenChange={openChange}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline">
          Turn off
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Turn off single sign-on?</AlertDialogTitle>
          <AlertDialogDescription>
            Everyone then signs in with a password. Users without one cannot sign in until you turn it on again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {save.isError ? <FailureAlert message={messageFor(reasonOf(save.error))} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            aria-disabled={save.isPending}
            onClick={() => save.mutate({ oidc: null }, { onSuccess: () => setOpen(false) })}
          >
            {save.isPending ? <Spinner aria-hidden="true" /> : null}
            {save.isPending ? 'Turning off' : 'Turn off'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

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
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { type AdminUser, type UserAction, useUserAction } from '@/lib/admin-users';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';

interface Confirmation {
  readonly title: string;
  readonly description: string;
  readonly confirm: string;
  readonly busy: string;
  readonly destructive?: boolean;
}

function confirmationOf(action: UserAction, name: string, self: boolean): Confirmation {
  switch (action) {
    case 'grantAdmin':
      return {
        title: `Make ${name} an admin?`,
        description: "They can then change these settings and manage every user. They still cannot see anyone else's finances.",
        confirm: 'Make admin',
        busy: 'Making admin',
      };
    case 'revokeAdmin':
      return self
        ? {
            title: 'Remove your admin rights?',
            description: 'You can then no longer open Administration. Another admin can give them back.',
            confirm: 'Remove admin rights',
            busy: 'Removing admin rights',
          }
        : {
            title: `Remove ${name}'s admin rights?`,
            description: 'They can then no longer open Administration.',
            confirm: 'Remove admin rights',
            busy: 'Removing admin rights',
          };
    case 'disable':
      return {
        title: `Disable ${name}?`,
        description: 'They are signed out everywhere and cannot sign in. Their banks stop syncing automatically. Their data stays.',
        confirm: 'Disable',
        busy: 'Disabling',
      };
    case 'enable':
      return { title: `Enable ${name}?`, description: 'They can sign in again.', confirm: 'Enable', busy: 'Enabling' };
    case 'delete':
      return {
        title: `Delete ${name}?`,
        description:
          'This deletes their bank logins and the accounts, depots and manual accounts only they own, with all history. Joint accounts stay with their co-owners. This cannot be undone.',
        confirm: 'Delete user',
        busy: 'Deleting',
        destructive: true,
      };
  }
}

// On Delete the reason means one of the user's banks is syncing, not a single bank login.
const deleteSyncRunningMessage = "One of this user's banks is syncing right now. Try again when it has finished.";

interface UserActionDialogProps {
  readonly user: AdminUser;
  readonly self: boolean;
  /** The action to confirm; `null` closes the dialog. */
  readonly action: UserAction | null;
  readonly onClose: () => void;
}

/** Asks before an admin action on a user and says what it does; the dialog stays open while it runs and when it fails. */
export function UserActionDialog({ user, self, action, onClose }: UserActionDialogProps) {
  const run = useUserAction();
  // The last action asked about, so the dialog keeps its text while it closes.
  const [shown, setShown] = useState<UserAction>(action ?? 'enable');
  if (action !== null && action !== shown) setShown(action);
  const text = confirmationOf(shown, user.displayName, self);
  const reason = run.isError ? reasonOf(run.error) : undefined;
  const failure =
    reason === undefined ? undefined : shown === 'delete' && reason === 'syncRunning' ? deleteSyncRunningMessage : messageFor(reason);

  return (
    <AlertDialog
      open={action !== null}
      onOpenChange={(open) => {
        if (open) return;
        run.reset();
        onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{text.title}</AlertDialogTitle>
          <AlertDialogDescription>{text.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {failure === undefined ? null : <FailureAlert message={failure} />}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* A plain button: the dialog stays open while the action runs and when it fails. */}
          <Button
            type="button"
            variant={text.destructive ? 'destructive' : 'default'}
            aria-disabled={run.isPending}
            onClick={() => run.mutate({ action: shown, userId: user.id }, { onSuccess: onClose })}
          >
            {run.isPending ? <Spinner aria-hidden="true" /> : null}
            {run.isPending ? text.busy : text.confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

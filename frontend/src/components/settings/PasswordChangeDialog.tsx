import { KeyRoundIcon } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { fieldMessage, formFailure, formMessage, submittedText } from '@/components/auth/form-failure';
import { PasswordField } from '@/components/auth/PasswordField';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { FieldGroup } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { useChangePassword } from '@/lib/session';

const mismatchMessage = 'The new passwords do not match.';

/**
 * "Change password" and its dialog: current, new and repeated password, sent
 * to `POST /api/auth/password`. The fields are uncontrolled and the dialog's
 * content unmounts on close, so a reopened dialog is empty.
 */
export function PasswordChangeDialog({ username }: { readonly username: string }) {
  const [open, setOpen] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const change = useChangePassword();

  const openChange = (next: boolean) => {
    if (!next) {
      change.reset();
      setMismatch(false);
    }
    setOpen(next);
  };

  const failure = change.isError
    ? formFailure(reasonOf(change.error), { currentPasswordRejected: 'current', passwordInvalid: 'next' } as const)
    : undefined;
  const alert = formMessage(failure);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The dialog renders in a portal, but React still bubbles its submit to the profile form.
    event.stopPropagation();
    const form = new FormData(event.currentTarget);
    const next = submittedText(form, 'next');
    if (next !== submittedText(form, 'repeat')) {
      change.reset();
      setMismatch(true);
      return;
    }
    setMismatch(false);
    change.mutate({ current: submittedText(form, 'current'), next }, { onSuccess: () => openChange(false) });
  };

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <KeyRoundIcon aria-hidden="true" strokeWidth={1.75} />
          Change password
        </Button>
      </DialogTrigger>
      <DialogContent>
        {/* The fields are `required`: the browser refuses an empty one before the repeat check. */}
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
            <DialogDescription>Enter your current password, then the new one twice.</DialogDescription>
          </DialogHeader>
          {alert === undefined ? null : <FailureAlert message={alert} />}
          {/* Lets password managers file the new password under the right account. */}
          <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
          <FieldGroup>
            <PasswordField
              name="current"
              label="Current password"
              autoComplete="current-password"
              error={fieldMessage(failure, 'current')}
            />
            <PasswordField name="next" label="New password" autoComplete="new-password" error={fieldMessage(failure, 'next')} />
            <PasswordField
              name="repeat"
              label="Repeat new password"
              autoComplete="new-password"
              hint={false}
              error={mismatch ? mismatchMessage : undefined}
            />
          </FieldGroup>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" aria-disabled={change.isPending}>
              {change.isPending ? <Spinner aria-hidden="true" /> : null}
              {change.isPending ? 'Changing password' : 'Change password'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

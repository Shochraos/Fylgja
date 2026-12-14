import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import type { FormEvent } from 'react';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { fieldMessage, formFailure, formMessage, submittedText } from '@/components/auth/form-failure';
import { LoadFailure } from '@/components/auth/LoadFailure';
import { PasswordField } from '@/components/auth/PasswordField';
import { Redirect } from '@/components/auth/Redirect';
import { SubmitButton } from '@/components/auth/SubmitButton';
import { Button } from '@/components/ui/button';
import { FieldGroup } from '@/components/ui/field';
import { reasonOf } from '@/lib/api-errors';
import { useChangePassword, useMe } from '@/lib/session';

// The password change of the signed-in user: forced after an admin reset, and
// (for now) reachable by URL. It stays outside the `_app` gate, which sends a
// user with a forced change here.
export const Route = createFileRoute('/change-password')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Change password · Finance Tracker' }] }),
  component: ChangePasswordPage,
});

function ChangePasswordPage() {
  const me = useMe();
  const change = useChangePassword();
  const navigate = useNavigate();

  // After a change the user is read again; until then keep the form in its busy state.
  if (change.isSuccess) return null;
  if (me.data === undefined) return me.isError ? <LoadFailure error={me.error} retry={() => void me.refetch()} /> : null;
  if (me.data === null) return <Redirect to="/sign-in" search={{ redirect: '/change-password' }} />;

  const forced = me.data.user.mustChangePassword;
  const failure = change.isError
    ? formFailure(reasonOf(change.error), { currentPasswordRejected: 'current', passwordInvalid: 'next' } as const)
    : undefined;
  const alert = formMessage(failure);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    change.mutate(
      { current: submittedText(form, 'current'), next: submittedText(form, 'next') },
      { onSuccess: () => void navigate({ to: '/', replace: true }) },
    );
  };

  return (
    <AuthLayout title="Change password" {...(forced ? { description: 'Choose a new password to continue.' } : {})}>
      <form className="flex flex-col gap-6" onSubmit={submit}>
        {alert === undefined ? null : <FailureAlert message={alert} />}
        {/* Lets password managers file the new password under the right account. */}
        <input type="text" name="username" autoComplete="username" value={me.data.user.username} readOnly hidden />
        <FieldGroup>
          <PasswordField name="current" label="Current password" autoComplete="current-password" error={fieldMessage(failure, 'current')} />
          <PasswordField name="next" label="New password" autoComplete="new-password" error={fieldMessage(failure, 'next')} />
        </FieldGroup>
        <div className="flex flex-col gap-2">
          <SubmitButton label="Change password" busyLabel="Changing password" pending={change.isPending} />
          {forced ? null : (
            <Button asChild variant="ghost" className="w-full">
              <Link to="/">Cancel</Link>
            </Button>
          )}
        </div>
      </form>
    </AuthLayout>
  );
}

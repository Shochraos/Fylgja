import type { FormEvent } from 'react';
import { FieldGroup } from '@/components/ui/field';
import type { FailureReason } from '@/lib/api-errors';
import type { NewUserInput } from '@/lib/session';
import { FailureAlert } from './FailureAlert';
import { fieldMessage, formFailure, formMessage, submittedText } from './form-failure';
import { PasswordField } from './PasswordField';
import { SubmitButton } from './SubmitButton';
import { TextField } from './TextField';

type NewUserField = 'username' | 'displayName' | 'password';

const fieldReasons: Partial<Record<FailureReason, NewUserField>> = {
  usernameInvalid: 'username',
  usernameTaken: 'username',
  displayNameInvalid: 'displayName',
  passwordInvalid: 'password',
};

interface NewUserFormProps {
  readonly submitLabel: string;
  readonly busyLabel: string;
  readonly pending: boolean;
  /** The reason the last submission failed, if it did. */
  readonly failed: FailureReason | undefined;
  readonly onSubmit: (input: NewUserInput) => void;
}

/** Username, name and password of a new local user: first-run setup and registration. */
export function NewUserForm({ submitLabel, busyLabel, pending, failed, onSubmit }: NewUserFormProps) {
  const failure = failed === undefined ? undefined : formFailure(failed, fieldReasons);
  const alert = formMessage(failure);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSubmit({
      username: submittedText(form, 'username'),
      displayName: submittedText(form, 'displayName'),
      password: submittedText(form, 'password'),
    });
  };
  return (
    <form className="flex flex-col gap-6" onSubmit={submit}>
      {alert === undefined ? null : <FailureAlert message={alert} />}
      <FieldGroup>
        <TextField name="username" label="Username" autoComplete="username" error={fieldMessage(failure, 'username')} />
        <TextField name="displayName" label="Name" autoComplete="name" error={fieldMessage(failure, 'displayName')} />
        <PasswordField name="password" label="Password" autoComplete="new-password" error={fieldMessage(failure, 'password')} />
      </FieldGroup>
      <SubmitButton label={submitLabel} busyLabel={busyLabel} pending={pending} />
    </form>
  );
}

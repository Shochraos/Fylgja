import { type FormEvent, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { submittedText } from '@/components/auth/form-failure';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { isBankLabel } from '@/lib/bank-label';
import { useChangeBankLogin } from '@/lib/bank-login-actions';
import type { BankLogin } from '@/lib/sync-state';

interface RenameDialogProps {
  readonly login: BankLogin;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** "Rename bank": the login's name, saved with `PATCH` and `label`. */
export function RenameDialog({ login, open, onOpenChange }: RenameDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <RenameForm login={login} onSaved={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({ login, onSaved }: { readonly login: BankLogin; readonly onSaved: () => void }) {
  const change = useChangeBankLogin();
  const [refused, setRefused] = useState(false);
  const id = useId();
  const nameId = `${id}-name`;
  const errorId = `${id}-error`;
  const reason = change.isError ? reasonOf(change.error) : undefined;
  const nameError = refused || reason === 'labelInvalid' ? messageFor('labelInvalid') : undefined;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const label = submittedText(new FormData(event.currentTarget), 'label').trim();
    if (!isBankLabel(label)) {
      change.reset();
      setRefused(true);
      return;
    }
    setRefused(false);
    if (label === login.label) {
      onSaved();
      return;
    }
    change.mutate({ loginId: login.id, label }, { onSuccess: onSaved });
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Rename bank</DialogTitle>
      </DialogHeader>
      {reason === undefined || reason === 'labelInvalid' ? null : <FailureAlert message={messageFor(reason)} />}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={nameId}>Name</FieldLabel>
          <Input
            id={nameId}
            name="label"
            type="text"
            autoComplete="off"
            defaultValue={login.label}
            required
            aria-invalid={nameError === undefined ? undefined : true}
            aria-describedby={nameError === undefined ? undefined : errorId}
          />
          {nameError === undefined ? null : <FieldError id={errorId}>{nameError}</FieldError>}
        </Field>
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={change.isPending}>
          {change.isPending ? <Spinner aria-hidden="true" /> : null}
          {change.isPending ? 'Saving' : 'Save'}
        </Button>
      </DialogFooter>
    </form>
  );
}

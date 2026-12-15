import { type FormEvent, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { fieldMessage, formFailure, formMessage, submittedText } from '@/components/auth/form-failure';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { submittedSync } from '@/lib/automatic-sync-input';
import { isBankLabel } from '@/lib/bank-label';
import { type AutomaticSync, useCreateBankLogin } from '@/lib/bank-login-actions';
import type { BankLogin } from '@/lib/sync-state';
import { AutomaticSyncFields } from './AutomaticSyncFields';
import { BankCredentialFields } from './BankCredentialFields';

// A new login starts with automatic sync off at 06:00, as in the API (ruling 2).
const defaultSync: AutomaticSync = { enabled: false, time: '06:00' };

interface AddBankDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The login was added; the dialog is already closing. */
  readonly onAdded: (login: BankLogin) => void;
}

/** "Add a bank": ING with a name, login name, PIN and automatic sync. */
export function AddBankDialog({ open, onOpenChange, onAdded }: AddBankDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <AddBankForm
          onAdded={(login) => {
            onOpenChange(false);
            onAdded(login);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** The form lives inside the dialog's content, which unmounts on close: a reopened dialog starts empty. */
function AddBankForm({ onAdded }: { readonly onAdded: (login: BankLogin) => void }) {
  const create = useCreateBankLogin();
  const [sync, setSync] = useState(defaultSync);
  const [labelRefused, setLabelRefused] = useState(false);
  const [timeRefused, setTimeRefused] = useState(false);
  const id = useId();
  const labelId = `${id}-label`;
  const labelHintId = `${id}-label-hint`;
  const labelErrorId = `${id}-label-error`;

  const failure = create.isError ? formFailure(reasonOf(create.error), { labelInvalid: 'label' } as const) : undefined;
  const labelError = labelRefused ? messageFor('labelInvalid') : fieldMessage(failure, 'label');
  const alert = formMessage(failure);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const label = submittedText(form, 'label').trim();
    const labelOk = isBankLabel(label);
    const sent = submittedSync(sync, defaultSync.time);
    setLabelRefused(!labelOk);
    setTimeRefused(sent === undefined);
    if (!labelOk || sent === undefined) return;
    create.mutate(
      { label, username: submittedText(form, 'username'), pin: submittedText(form, 'pin'), sync: sent },
      { onSuccess: (login) => onAdded(login) },
    );
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Add a bank</DialogTitle>
        <DialogDescription>Finance Tracker reads balances and transactions. It cannot make payments.</DialogDescription>
      </DialogHeader>
      {alert === undefined ? null : <FailureAlert message={alert} />}
      <FieldGroup>
        <Field>
          <FieldTitle>Bank</FieldTitle>
          <p className="text-sm">ING</p>
        </Field>
        <Field>
          <FieldLabel htmlFor={labelId}>Name</FieldLabel>
          <Input
            id={labelId}
            name="label"
            type="text"
            autoComplete="off"
            defaultValue="ING"
            required
            aria-invalid={labelError === undefined ? undefined : true}
            aria-describedby={labelError === undefined ? labelHintId : labelErrorId}
          />
          {labelError === undefined ? (
            <FieldDescription id={labelHintId}>How this bank appears in Finance Tracker.</FieldDescription>
          ) : (
            <FieldError id={labelErrorId}>{labelError}</FieldError>
          )}
        </Field>
        <BankCredentialFields />
        <AutomaticSyncFields value={sync} onChange={setSync} timeError={timeRefused ? 'Enter a time such as 06:00.' : undefined} />
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={create.isPending}>
          {create.isPending ? <Spinner aria-hidden="true" /> : null}
          {create.isPending ? 'Connecting' : 'Connect bank'}
        </Button>
      </DialogFooter>
    </form>
  );
}

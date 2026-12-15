import { type FormEvent, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { isBankLabel } from '@/lib/bank-label';
import { type ManualBank, useRenameManualBank } from '@/lib/manual-banks';

interface RenameManualBankDialogProps {
  readonly bank: ManualBank;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** "Rename bank" for a manual bank (`PATCH /api/manual-banks/:id`). */
export function RenameManualBankDialog({ bank, open, onOpenChange }: RenameManualBankDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <RenameForm bank={bank} onSaved={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({ bank, onSaved }: { readonly bank: ManualBank; readonly onSaved: () => void }) {
  const rename = useRenameManualBank();
  const [name, setName] = useState(bank.name);
  const [refused, setRefused] = useState(false);
  const id = useId();
  const nameId = `${id}-name`;
  const reason = rename.isError ? reasonOf(rename.error) : undefined;
  const nameError = refused || reason === 'nameInvalid' ? messageFor('nameInvalid') : undefined;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    setRefused(!isBankLabel(trimmed));
    if (!isBankLabel(trimmed)) return;
    if (trimmed === bank.name) onSaved();
    else rename.mutate({ bankId: bank.id, name: trimmed }, { onSuccess: onSaved });
  };

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Rename bank</DialogTitle>
      </DialogHeader>
      {reason === undefined || reason === 'nameInvalid' ? null : <FailureAlert message={messageFor(reason)} />}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={nameId}>Name</FieldLabel>
          <Input
            id={nameId}
            type="text"
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={nameError === undefined ? undefined : true}
            aria-describedby={nameError === undefined ? undefined : `${nameId}-error`}
          />
          {nameError === undefined ? null : <FieldError id={`${nameId}-error`}>{nameError}</FieldError>}
        </Field>
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={rename.isPending}>
          {rename.isPending ? <Spinner aria-hidden="true" /> : null}
          {rename.isPending ? 'Saving' : 'Save'}
        </Button>
      </DialogFooter>
    </form>
  );
}

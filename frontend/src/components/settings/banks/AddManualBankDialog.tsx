import { PlusIcon, XIcon } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { type FailureReason, reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { isBankLabel } from '@/lib/bank-label';
import {
  type AccountDraft,
  type DraftErrors,
  draftErrorsOf,
  hasDraftErrors,
  newAccountDraft,
  newAccountOf,
} from '@/lib/manual-account-draft';
import { useAddManualBank } from '@/lib/manual-banks';
import { ManualAccountFields } from './ManualAccountFields';

interface AddManualBankDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** "Add a manual bank": a bank the app cannot read, with one or more accounts whose balances the user enters. */
export function AddManualBankDialog({ open, onOpenChange }: AddManualBankDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <AddManualBankForm onAdded={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

interface DraftRow {
  readonly key: number;
  readonly draft: AccountDraft;
}

/** The accounts an earlier submit could not add, after the bank itself was added. */
interface NotAdded {
  readonly bankId: string;
  readonly bankName: string;
  readonly names: readonly string[];
  readonly reason: FailureReason;
}

function notAddedMessage({ bankName, names, reason }: NotAdded): string {
  const list = new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
  const which = names.length === 1 ? 'this account' : 'these accounts';
  return `${bankName} was added, but not ${which}: ${list}. ${messageFor(reason)}`;
}

function AddManualBankForm({ onAdded }: { readonly onAdded: () => void }) {
  const add = useAddManualBank();
  const id = useId();
  const nameId = `${id}-name`;
  const [name, setName] = useState('');
  const [nameRefused, setNameRefused] = useState(false);
  const [rows, setRows] = useState<readonly DraftRow[]>([{ key: 0, draft: newAccountDraft }]);
  const [nextKey, setNextKey] = useState(1);
  const [errors, setErrors] = useState<Readonly<Record<number, DraftErrors>>>({});
  const [notAdded, setNotAdded] = useState<NotAdded | null>(null);

  const bankFailure = add.isError ? reasonOf(add.error) : undefined;
  const nameError = nameRefused || bankFailure === 'nameInvalid' ? messageFor('nameInvalid') : undefined;
  const alert = bankFailure === undefined || bankFailure === 'nameInvalid' ? undefined : messageFor(bankFailure);

  const change = (key: number, draft: AccountDraft) => setRows(rows.map((row) => (row.key === key ? { key, draft } : row)));

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const bankName = notAdded?.bankName ?? name.trim();
    const found = Object.fromEntries(rows.map(({ key, draft }) => [key, draftErrorsOf(draft)]));
    const nameOk = notAdded !== null || isBankLabel(bankName);
    setNameRefused(!nameOk);
    setErrors(found);
    if (!nameOk || Object.values(found).some(hasDraftErrors)) return;
    add.mutate(
      { bankId: notAdded?.bankId, name: bankName, accounts: rows.map(({ draft }) => newAccountOf(draft)) },
      {
        onSuccess: ({ bankId, failed }) => {
          if (failed.length === 0) {
            onAdded();
            return;
          }
          // The bank and the added accounts stay; the form keeps only what failed.
          const left = failed.map(({ index }) => rows[index]).filter((row) => row !== undefined);
          setRows(left);
          setNotAdded({
            bankId,
            bankName,
            names: left.map(({ draft }) => draft.displayName.trim()),
            reason: failed[0]?.reason ?? 'unknown',
          });
        },
      },
    );
  };

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Add a manual bank</DialogTitle>
        <DialogDescription>For a bank Finance Tracker cannot read. You enter its balances yourself.</DialogDescription>
      </DialogHeader>
      {notAdded === null ? null : <FailureAlert message={notAddedMessage(notAdded)} />}
      {alert === undefined ? null : <FailureAlert message={alert} />}
      <FieldGroup>
        {notAdded === null ? (
          <Field>
            <FieldLabel htmlFor={nameId}>Bank name</FieldLabel>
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
        ) : (
          <Field>
            <FieldTitle>Bank name</FieldTitle>
            <p className="text-sm">{notAdded.bankName}</p>
            <FieldDescription>Added. The accounts below are still missing.</FieldDescription>
          </Field>
        )}
        {rows.map(({ key, draft }, index) => (
          <div key={key} className="relative rounded-lg border p-3">
            {/* The legend stays the fieldset's first child, so it names the group. */}
            <FieldSet>
              <FieldLegend variant="label">Account {index + 1}</FieldLegend>
              <ManualAccountFields value={draft} onChange={(next) => change(key, next)} errors={errors[key] ?? {}} withCurrency />
            </FieldSet>
            {rows.length === 1 ? null : (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-1.5 right-1.5"
                aria-label={`Remove account ${index + 1}`}
                onClick={() => setRows(rows.filter((row) => row.key !== key))}
              >
                <XIcon aria-hidden="true" strokeWidth={1.75} />
              </Button>
            )}
          </div>
        ))}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setRows([...rows, { key: nextKey, draft: newAccountDraft }]);
              setNextKey(nextKey + 1);
            }}
          >
            <PlusIcon aria-hidden="true" strokeWidth={1.75} />
            Add another account
          </Button>
        </div>
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {notAdded === null ? 'Cancel' : 'Close'}
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={add.isPending}>
          {add.isPending ? <Spinner aria-hidden="true" /> : null}
          {add.isPending ? 'Adding' : notAdded === null ? 'Add manual bank' : 'Add accounts'}
        </Button>
      </DialogFooter>
    </form>
  );
}

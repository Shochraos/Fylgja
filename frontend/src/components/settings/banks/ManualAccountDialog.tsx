import { type FormEvent, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import {
  type AccountDraft,
  type DraftErrors,
  draftErrorsOf,
  hasDraftErrors,
  newAccountDraft,
  newAccountOf,
} from '@/lib/manual-account-draft';
import { type ManualAccount, useAddManualAccount, useChangeManualAccount } from '@/lib/manual-banks';
import { ManualAccountFields } from './ManualAccountFields';

/** Add an account under `bankId` (or under none), or edit `account`. */
export type ManualAccountTarget =
  | { readonly mode: 'add'; readonly bankId: string | null }
  | { readonly mode: 'edit'; readonly account: ManualAccount };

interface ManualAccountDialogProps {
  readonly target: ManualAccountTarget;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** "Add an account" (name, kind, currency) or "Edit account" (name and kind; the currency stays). */
export function ManualAccountDialog({ target, open, onOpenChange }: ManualAccountDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <ManualAccountForm target={target} onSaved={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function draftOf(target: ManualAccountTarget): AccountDraft {
  if (target.mode === 'add') return newAccountDraft;
  const { displayName, kind, currency } = target.account;
  return { displayName, kind, currency };
}

function ManualAccountForm({ target, onSaved }: { readonly target: ManualAccountTarget; readonly onSaved: () => void }) {
  const add = useAddManualAccount();
  const change = useChangeManualAccount();
  const [draft, setDraft] = useState(() => draftOf(target));
  const [errors, setErrors] = useState<DraftErrors>({});
  const pending = add.isPending || change.isPending;
  const failed = add.isError ? add.error : change.isError ? change.error : undefined;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const found = draftErrorsOf(draft);
    setErrors(found);
    if (hasDraftErrors(found)) return;
    const account = newAccountOf(draft);
    if (target.mode === 'add') {
      add.mutate({ bankId: target.bankId, account }, { onSuccess: onSaved });
      return;
    }
    // Only what changed is sent.
    const { id, displayName, kind } = target.account;
    const changed = {
      ...(account.displayName === displayName ? {} : { displayName: account.displayName }),
      ...(account.kind === kind ? {} : { kind: account.kind }),
    };
    if (Object.keys(changed).length === 0) onSaved();
    else change.mutate({ accountId: id, ...changed }, { onSuccess: onSaved });
  };

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{target.mode === 'add' ? 'Add an account' : 'Edit account'}</DialogTitle>
      </DialogHeader>
      {failed === undefined ? null : <FailureAlert message={messageFor(reasonOf(failed))} />}
      <ManualAccountFields value={draft} onChange={setDraft} errors={errors} withCurrency={target.mode === 'add'} />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={pending}>
          {pending ? <Spinner aria-hidden="true" /> : null}
          {pending ? 'Saving' : target.mode === 'add' ? 'Add account' : 'Save'}
        </Button>
      </DialogFooter>
    </form>
  );
}

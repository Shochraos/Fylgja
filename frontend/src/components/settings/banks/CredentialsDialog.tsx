import type { FormEvent } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { submittedText } from '@/components/auth/form-failure';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldGroup } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useSaveBankCredentials } from '@/lib/bank-login-actions';
import type { BankLogin } from '@/lib/sync-state';
import { BankCredentialFields } from './BankCredentialFields';

interface CredentialsDialogProps {
  readonly login: BankLogin;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * "Change login" (or "Add login" while none is stored): a new login name and
 * PIN for the bank login. Saving also lifts a stop after a refused sign-in.
 */
export function CredentialsDialog({ login, open, onOpenChange }: CredentialsDialogProps) {
  const title = login.credentials === 'stored' ? 'Change login' : 'Add login';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <CredentialsForm loginId={login.id} title={title} onSaved={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

interface CredentialsFormProps {
  readonly loginId: string;
  readonly title: string;
  readonly onSaved: () => void;
}

/** Unmounts with the dialog's content, so the fields and the save's variables go when it closes. */
function CredentialsForm({ loginId, title, onSaved }: CredentialsFormProps) {
  const save = useSaveBankCredentials();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    save.mutate({ loginId, username: submittedText(form, 'username'), pin: submittedText(form, 'pin') }, { onSuccess: onSaved });
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          The login name and PIN you use for ING online banking. Saving also lets Finance Tracker sign in again after ING refused it.
        </DialogDescription>
      </DialogHeader>
      {save.isError ? <FailureAlert message={messageFor(reasonOf(save.error))} /> : null}
      <FieldGroup>
        <BankCredentialFields />
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={save.isPending}>
          {save.isPending ? <Spinner aria-hidden="true" /> : null}
          {save.isPending ? 'Saving' : 'Save login'}
        </Button>
      </DialogFooter>
    </form>
  );
}

import { type FormEvent, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldGroup } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { submittedSync } from '@/lib/automatic-sync-input';
import { useChangeBankLogin } from '@/lib/bank-login-actions';
import type { BankLogin } from '@/lib/sync-state';
import { AutomaticSyncFields } from './AutomaticSyncFields';

interface AutomaticSyncDialogProps {
  readonly login: BankLogin;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** "Automatic sync": the login's daily switch and time, saved with `PATCH` and `sync`. */
export function AutomaticSyncDialog({ login, open, onOpenChange }: AutomaticSyncDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <AutomaticSyncForm login={login} onSaved={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function AutomaticSyncForm({ login, onSaved }: { readonly login: BankLogin; readonly onSaved: () => void }) {
  const change = useChangeBankLogin();
  const [sync, setSync] = useState(login.sync);
  const [timeRefused, setTimeRefused] = useState(false);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const sent = submittedSync(sync, login.sync.time);
    setTimeRefused(sent === undefined);
    if (sent === undefined) return;
    change.mutate({ loginId: login.id, sync: sent }, { onSuccess: onSaved });
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Automatic sync</DialogTitle>
        <DialogDescription>Finance Tracker syncs {login.label} once a day at the time you choose.</DialogDescription>
      </DialogHeader>
      {change.isError ? <FailureAlert message={messageFor(reasonOf(change.error))} /> : null}
      <FieldGroup>
        <AutomaticSyncFields value={sync} onChange={setSync} timeError={timeRefused ? 'Enter a time such as 06:00.' : undefined} />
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

import { CircleCheckIcon, KeyRoundIcon, TriangleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type SignInStep, signInStepOf } from '@/lib/bank-login-action';
import { useConfirmWebSignIn, useSyncNow } from '@/lib/bank-login-actions';
import { formatInstantDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import type { BankLogin } from '@/lib/sync-state';

interface IngSignInDialogProps {
  readonly login: BankLogin;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Leaves this dialog for Change login. */
  readonly onChangeLogin: () => void;
  /** Opened right after Recover closed an interrupted run. */
  readonly recovered?: boolean;
}

/**
 * "Sign in to ING": the holder signs in to online banking once, then presses
 * Done (90-day rule, a halt, a closed interrupted run) or, for an approval,
 * syncs again. Either way the dialog then offers Sync now.
 */
export function IngSignInDialog({ login, open, onOpenChange, onChangeLogin, recovered = false }: IngSignInDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-svh overflow-y-auto sm:max-w-md">
        <SignInSteps login={login} recovered={recovered} onClose={() => onOpenChange(false)} onChangeLogin={onChangeLogin} />
      </DialogContent>
    </Dialog>
  );
}

/** Why ING waits for the holder, from the login as the dialog opened. */
function situationOf(login: BankLogin, step: SignInStep, recovered: boolean, locale: string): string {
  if (step === 'approval') return 'ING asked you to approve access. Finance Tracker cannot approve it for you.';
  if (recovered || login.interrupted) return 'The interrupted sync was closed. Sign in once before the next sync.';
  if (login.authHalted) return 'ING refused the last sign-in, so Finance Tracker stopped signing in with this login.';
  const dueAt = login.webSignIn?.dueAt ?? null;
  const due = dueAt === null ? '' : ` This login is due by ${formatInstantDay(dueAt, locale)}.`;
  return `ING asks you to sign in to online banking at least every 90 days.${due}`;
}

interface SignInStepsProps {
  readonly login: BankLogin;
  readonly recovered: boolean;
  readonly onClose: () => void;
  readonly onChangeLogin: () => void;
}

function SignInSteps({ login, recovered, onClose, onChangeLogin }: SignInStepsProps) {
  const locale = useLocale();
  // Fixed when the dialog opens; Done changes the login while the dialog still shows.
  const [step] = useState(() => signInStepOf(login));
  const [situation] = useState(() => situationOf(login, step, recovered, locale));
  const confirm = useConfirmWebSignIn();
  const sync = useSyncNow();
  const ready = step === 'approval' || confirm.isSuccess;
  const failed = confirm.isError ? confirm.error : sync.isError ? sync.error : undefined;

  return (
    <div className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Sign in to ING</DialogTitle>
        <DialogDescription>{situation}</DialogDescription>
      </DialogHeader>
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
        <li>Sign in at ing.de or in the ING app with this login.</li>
        {step === 'approval' ? (
          <>
            <li>Confirm what ING asks you to approve.</li>
            <li>Come back here and press Sync now.</li>
          </>
        ) : (
          <li>If ING lets you in, come back here and press Done.</li>
        )}
      </ol>
      {step === 'done' && !confirm.isSuccess ? (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden="true" strokeWidth={1.75} />
          <AlertDescription>
            <p>
              If ING says the PIN is wrong, change the login here instead. Pressing Done after a wrong PIN costs one more failed sign-in at
              ING, and too many lock your online access.
            </p>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onChangeLogin}>
              <KeyRoundIcon aria-hidden="true" strokeWidth={1.75} />
              Change login
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {confirm.isSuccess ? (
        <p role="status" className="flex items-center gap-2 text-sm">
          <CircleCheckIcon aria-hidden="true" strokeWidth={1.75} className="size-4 shrink-0 text-positive" />
          Sign-in confirmed. Sync now to read your accounts.
        </p>
      ) : null}
      {failed === undefined ? null : <FailureAlert message={messageFor(reasonOf(failed))} />}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {confirm.isSuccess ? 'Close' : 'Cancel'}
          </Button>
        </DialogClose>
        {ready ? (
          <Button type="button" disabled={sync.isPending} onClick={() => sync.mutate(login.id, { onSuccess: onClose })}>
            {sync.isPending ? <Spinner aria-hidden="true" /> : null}
            {sync.isPending ? 'Starting sync' : 'Sync now'}
          </Button>
        ) : (
          <Button type="button" disabled={confirm.isPending} onClick={() => confirm.mutate(login.id)}>
            {confirm.isPending ? <Spinner aria-hidden="true" /> : null}
            {confirm.isPending ? 'Confirming' : 'Done'}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}

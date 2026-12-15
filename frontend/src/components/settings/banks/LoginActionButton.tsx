import { RefreshCwIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { type BankLoginAction, primaryLabels } from '@/hooks/use-bank-login-action';

// A bank login's next action as one button, on the Banks and sync tab and on
// the dashboard alike: its label, its spinner while its request runs, and the
// quiet outline for the routine actions.

interface LoginActionButtonProps {
  readonly wiring: Pick<BankLoginAction, 'action' | 'busy' | 'pending' | 'run'>;
  /** Draws even a routine action filled: it stands in a notice that asks for it. */
  readonly emphasis?: boolean;
}

export function LoginActionButton({ wiring, emphasis = false }: LoginActionButtonProps) {
  const { action, busy, pending, run } = wiring;
  if (action === 'none') return null;
  const quiet = !emphasis && (action === 'syncNow' || action === 'chooseAccounts');
  return (
    // aria-disabled, not disabled, while busy: a disabled button loses the focus, and Recover's dialog returns it here.
    <Button type="button" size="sm" variant={quiet ? 'outline' : 'default'} aria-disabled={busy} onClick={run[action]}>
      {pending[action] ? (
        <Spinner aria-hidden="true" />
      ) : action === 'syncNow' ? (
        <RefreshCwIcon aria-hidden="true" strokeWidth={1.75} />
      ) : null}
      {pending[action] ? primaryLabels[action].busy : primaryLabels[action].idle}
    </Button>
  );
}

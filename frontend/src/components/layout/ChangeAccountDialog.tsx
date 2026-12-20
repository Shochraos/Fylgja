import { Dialog, DialogContent } from '@/components/ui/dialog';
import { type AccountChoice, AccountPicker } from './AccountPicker';

interface ChangeAccountDialogProps {
  /** Whether the picker shows; it closes on Escape, on its close button and after a choice. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The accounts no Account card of the page shows yet. */
  readonly accounts: readonly AccountChoice[];
  readonly onPick: (account: AccountChoice) => void;
  /** Where the focus goes once the dialog has closed: the menu that opened it. */
  readonly onClosed: () => void;
}

/** Change account of an Account card: the account picker, confirmed with Show. */
export function ChangeAccountDialog({ open, onOpenChange, accounts, onPick, onClosed }: ChangeAccountDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        {accounts.length > 0 ? <AccountPicker accounts={accounts} confirmLabel="Show" onPick={onPick} /> : null}
      </DialogContent>
    </Dialog>
  );
}

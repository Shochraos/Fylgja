import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { CardAccount } from '@/lib/card-layout/layout-edits';

// The account step of an Account card, inside a dialog: one choice card per
// account no Account card of the page shows yet, the first one chosen. Add
// card confirms with Add and can go back to the card list; Change account
// confirms with Show.

/** An account an Account card can show, with the line that tells it apart. */
export interface AccountChoice extends CardAccount {
  /** "ING · Checking · ••3000" */
  readonly detail: string;
}

interface AccountPickerProps {
  /** The accounts to choose from; never empty, because the dialogs offer the step only with an account left. */
  readonly accounts: readonly AccountChoice[];
  readonly confirmLabel: 'Add' | 'Show';
  readonly onPick: (account: AccountChoice) => void;
  /** Back to the card list of Add card. */
  readonly onBack?: () => void;
}

export function AccountPicker({ accounts, confirmLabel, onPick, onBack }: AccountPickerProps) {
  const id = useId();
  const [chosen, setChosen] = useState<string | undefined>(accounts[0]?.id);
  const picked = accounts.find((account) => account.id === chosen) ?? accounts[0];
  return (
    <>
      <DialogHeader>
        <DialogTitle>Choose an account</DialogTitle>
      </DialogHeader>
      {/* Many accounts scroll inside the dialog; the padding keeps the focus rings clear of the clip. */}
      <div className="-m-1 max-h-96 overflow-y-auto p-1">
        <RadioGroup aria-label="Account" value={picked?.id ?? ''} onValueChange={setChosen}>
          {accounts.map((account) => {
            const itemId = `${id}-${account.id}`;
            return (
              <FieldLabel key={account.id} htmlFor={itemId}>
                <Field orientation="horizontal">
                  <RadioGroupItem
                    value={account.id}
                    id={itemId}
                    aria-labelledby={`${itemId}-title`}
                    aria-describedby={`${itemId}-detail`}
                  />
                  <FieldContent>
                    <FieldTitle id={`${itemId}-title`}>{account.label}</FieldTitle>
                    <FieldDescription id={`${itemId}-detail`}>{account.detail}</FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            );
          })}
        </RadioGroup>
      </div>
      <DialogFooter>
        {onBack === undefined ? null : (
          <Button type="button" variant="outline" onClick={onBack}>
            Back
          </Button>
        )}
        <Button type="button" aria-disabled={picked === undefined} onClick={() => (picked === undefined ? undefined : onPick(picked))}>
          {confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

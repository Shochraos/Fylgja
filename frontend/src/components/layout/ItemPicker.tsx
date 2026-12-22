import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { ItemChoice } from '@/lib/card-layout/card-items';
import { boundCardTexts, cardName } from '@/lib/card-layout/card-types';
import type { BoundType } from '../../../../backend/src/preferences/card-layout';

// The item step of a bound card, inside a dialog: one choice card per item no
// card of the page shows yet, the first one chosen. Add card confirms with Add
// and can go back to the card list; the card menu's change entry confirms with
// Show.

interface ItemPickerProps {
  readonly type: BoundType;
  /** The items to choose from; never empty, because the dialogs offer the step only with an item left. */
  readonly items: readonly ItemChoice[];
  readonly confirmLabel: 'Add' | 'Show';
  readonly onPick: (item: ItemChoice) => void;
  /** Back to the card list of Add card. */
  readonly onBack?: () => void;
}

export function ItemPicker({ type, items, confirmLabel, onPick, onBack }: ItemPickerProps) {
  const id = useId();
  const [chosen, setChosen] = useState<string | undefined>(items[0]?.id);
  const picked = items.find((item) => item.id === chosen) ?? items[0];
  return (
    <>
      <DialogHeader>
        <DialogTitle>{boundCardTexts[type].choose}</DialogTitle>
      </DialogHeader>
      {/* Many items scroll inside the dialog; the padding keeps the focus rings clear of the clip. */}
      <div className="-m-1 max-h-96 overflow-y-auto p-1">
        <RadioGroup aria-label={cardName({ type })} value={picked?.id ?? ''} onValueChange={setChosen}>
          {items.map((item) => {
            const itemId = `${id}-${item.id}`;
            return (
              <FieldLabel key={item.id} htmlFor={itemId}>
                <Field orientation="horizontal">
                  <RadioGroupItem
                    value={item.id}
                    id={itemId}
                    aria-labelledby={`${itemId}-title`}
                    aria-describedby={item.detail === null ? undefined : `${itemId}-detail`}
                  />
                  <FieldContent>
                    <FieldTitle id={`${itemId}-title`}>{item.label}</FieldTitle>
                    {item.detail === null ? null : <FieldDescription id={`${itemId}-detail`}>{item.detail}</FieldDescription>}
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

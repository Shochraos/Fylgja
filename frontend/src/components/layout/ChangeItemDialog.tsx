import { Dialog, DialogContent } from '@/components/ui/dialog';
import type { ItemChoice } from '@/lib/card-layout/card-items';
import type { BoundType } from '../../../../backend/src/preferences/card-layout';
import { ItemPicker } from './ItemPicker';

interface ChangeItemDialogProps {
  /** Whether the picker shows; it closes on Escape, on its close button and after a choice. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The type of the card being changed. */
  readonly type: BoundType;
  /** The items no card of the page shows yet. */
  readonly items: readonly ItemChoice[];
  readonly onPick: (item: ItemChoice) => void;
  /** Where the focus goes once the dialog has closed: the menu that opened it. */
  readonly onClosed: () => void;
}

/** Another item for a bound card: the item picker, confirmed with Show. */
export function ChangeItemDialog({ open, onOpenChange, type, items, onPick, onClosed }: ChangeItemDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        {items.length > 0 ? <ItemPicker type={type} items={items} confirmLabel="Show" onPick={onPick} /> : null}
      </DialogContent>
    </Dialog>
  );
}

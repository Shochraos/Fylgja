import { EllipsisIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { manualKindLabel } from '@/lib/account-kinds';
import { formatAmount, formatDay } from '@/lib/format';
import type { ManualAccount } from '@/lib/manual-banks';
import { DeleteManualDialog } from './DeleteManualDialog';
import { ManualAccountDialog } from './ManualAccountDialog';
import { RowMenuAction } from './RowMenuAction';

type AccountDialog = 'edit' | 'delete';

interface ManualAccountItemProps {
  readonly account: ManualAccount;
  readonly locale: string;
  readonly today: string;
}

/** One account of an expanded manual bank: kind, currency, newest balance and its day, and its menu. */
export function ManualAccountItem({ account, locale, today }: ManualAccountItemProps) {
  const titleId = useId();
  const [dialog, setDialog] = useState<AccountDialog | null>(null);
  // A dialog chosen in the menu opens once the menu has given focus back to its trigger.
  const menuChoice = useRef<AccountDialog | null>(null);
  const { latest } = account;

  return (
    <li aria-labelledby={titleId} className="flex items-center gap-3 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p id={titleId} className="text-sm leading-snug font-medium break-words">
          {account.displayName}
        </p>
        <p className="text-xs text-muted-foreground">
          {manualKindLabel(account.kind)} · {account.currency}
        </p>
      </div>
      <div className="flex flex-col items-end gap-0.5 text-right">
        <p className="text-sm font-medium tabular-nums">
          {latest === null ? 'No balance yet' : formatAmount(latest.amountMinor, account.currency, locale)}
        </p>
        {latest === null ? null : <p className="text-xs text-muted-foreground">on {formatDay(latest.day, locale, today)}</p>}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${account.displayName}`}>
            <EllipsisIcon aria-hidden="true" strokeWidth={1.75} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-48"
          onCloseAutoFocus={() => {
            const next = menuChoice.current;
            menuChoice.current = null;
            if (next !== null) setDialog(next);
          }}
        >
          <RowMenuAction icon={PencilIcon} label="Edit account" onSelect={() => (menuChoice.current = 'edit')} />
          <DropdownMenuSeparator />
          <RowMenuAction icon={Trash2Icon} label="Delete account" destructive onSelect={() => (menuChoice.current = 'delete')} />
        </DropdownMenuContent>
      </DropdownMenu>
      <ManualAccountDialog
        target={{ mode: 'edit', account }}
        open={dialog === 'edit'}
        onOpenChange={(open) => setDialog(open ? 'edit' : null)}
      />
      <DeleteManualDialog
        target={{ kind: 'account', account }}
        open={dialog === 'delete'}
        onOpenChange={(open) => setDialog(open ? 'delete' : null)}
      />
    </li>
  );
}

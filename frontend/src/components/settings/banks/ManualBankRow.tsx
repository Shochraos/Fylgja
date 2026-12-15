import { ChevronDownIcon, EllipsisIcon, PencilIcon, PlusIcon, Trash2Icon, WalletIcon } from 'lucide-react';
import { Fragment, useId, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { todayInBerlin } from '@/lib/berlin-day';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { type ManualGroup, newestDayOf } from '@/lib/manual-groups';
import { DeleteManualDialog } from './DeleteManualDialog';
import { ManualAccountDialog } from './ManualAccountDialog';
import { ManualAccountItem } from './ManualAccountItem';
import { RenameManualBankDialog } from './RenameManualBankDialog';
import { RowMenuAction } from './RowMenuAction';
import { UpdateBalancesDialog } from './UpdateBalancesDialog';

type BankDialog = 'update' | 'addAccount' | 'rename' | 'delete';

const unbankedTitle = 'Accounts without a bank';

/** `TD` for "Testbank Depot": the first letters of the first two words. */
function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter((word) => word !== '')
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? '')
    .join('');
}

/** "2 accounts", "balances entered by hand on 3 Nov": the parts of the row's summary line. */
function summaryPartsOf({ accounts }: ManualGroup, locale: string, today: string): readonly string[] {
  if (accounts.length === 0) return ['No accounts yet'];
  const count = accounts.length === 1 ? '1 account' : `${accounts.length} accounts`;
  const newest = newestDayOf(accounts);
  return [count, newest === null ? 'no balances yet' : `balances entered by hand on ${formatDay(newest, locale, today)}`];
}

/**
 * A manual bank, or the accounts under no bank, in the Bank connections card:
 * the "Manual" badge, its accounts and newest day, Update balances, and a list
 * of its accounts that opens below the row.
 */
export function ManualBankRow({ group }: { readonly group: ManualGroup }) {
  const locale = useLocale();
  const today = todayInBerlin();
  const titleId = useId();
  const accountsId = useId();
  const [dialog, setDialog] = useState<BankDialog | null>(null);
  const [expanded, setExpanded] = useState(false);
  const menuChoice = useRef<BankDialog | null>(null);
  const { bank, accounts } = group;
  const name = bank?.name ?? unbankedTitle;
  const open = (kind: BankDialog) => ({ open: dialog === kind, onOpenChange: (next: boolean) => setDialog(next ? kind : null) });

  return (
    <li aria-labelledby={titleId}>
      <Item>
        <ItemMedia>
          <span
            aria-hidden="true"
            className="flex size-10 items-center justify-center rounded-md bg-secondary text-xs font-semibold text-secondary-foreground"
          >
            {bank === null ? <WalletIcon className="size-4" strokeWidth={1.75} /> : initialsOf(bank.name)}
          </span>
        </ItemMedia>
        <ItemContent>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ItemTitle id={titleId}>{name}</ItemTitle>
            <Badge variant="outline">Manual</Badge>
          </div>
          <ItemDescription>
            {/* The line wraps only between parts, and a no-break space keeps each dot with the part before it. */}
            {summaryPartsOf(group, locale, today).map((part, index) => (
              <Fragment key={part}>
                {index === 0 ? null : '\u00a0· '}
                <span className="whitespace-nowrap">{part}</span>
              </Fragment>
            ))}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="@max-md/main:ml-12.5 @max-md/main:basis-full">
          {accounts.length > 0 ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setDialog('update')}>
              Update balances
            </Button>
          ) : bank === null ? null : (
            <Button type="button" size="sm" variant="outline" onClick={() => setDialog('addAccount')}>
              <PlusIcon aria-hidden="true" strokeWidth={1.75} />
              Add account
            </Button>
          )}
          {accounts.length === 0 ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Accounts of ${name}`}
              aria-expanded={expanded}
              aria-controls={accountsId}
              onClick={() => setExpanded(!expanded)}
            >
              <ChevronDownIcon
                aria-hidden="true"
                strokeWidth={1.75}
                className="transition-transform duration-150 in-aria-expanded:rotate-180"
              />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${name}`}>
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
              <RowMenuAction icon={PlusIcon} label="Add account" onSelect={() => (menuChoice.current = 'addAccount')} />
              {bank === null ? null : (
                <>
                  <RowMenuAction icon={PencilIcon} label="Rename bank" onSelect={() => (menuChoice.current = 'rename')} />
                  <DropdownMenuSeparator />
                  <RowMenuAction icon={Trash2Icon} label="Delete bank" destructive onSelect={() => (menuChoice.current = 'delete')} />
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </ItemActions>
        {expanded && accounts.length > 0 ? (
          <ul id={accountsId} className="flex basis-full flex-col divide-y rounded-lg bg-muted/50 px-3 @md/main:ml-12.5">
            {accounts.map((account) => (
              <ManualAccountItem key={account.id} account={account} locale={locale} today={today} />
            ))}
          </ul>
        ) : null}
      </Item>
      {accounts.length === 0 ? null : <UpdateBalancesDialog group={group} {...open('update')} />}
      <ManualAccountDialog target={{ mode: 'add', bankId: bank?.id ?? null }} {...open('addAccount')} />
      {bank === null ? null : (
        <>
          <RenameManualBankDialog bank={bank} {...open('rename')} />
          <DeleteManualDialog target={{ kind: 'bank', bank, accounts }} {...open('delete')} />
        </>
      )}
    </li>
  );
}

import { ClockIcon, EllipsisIcon, KeyRoundIcon, PencilIcon, RefreshCwIcon, Trash2Icon, WalletIcon } from 'lucide-react';
import { Fragment, useId, useRef, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { SyncStateBadge } from '@/components/shell/SyncStateBadge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { automaticSyncLineOf, type PrimaryAction, primaryActionOf, webSignInLineOf } from '@/lib/bank-login-action';
import { useRecoverBankLogin, useSyncNow } from '@/lib/bank-login-actions';
import { formatInstant } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { type BankLogin, syncLabelOf, syncStateOf } from '@/lib/sync-state';
import { AutomaticSyncDialog } from './AutomaticSyncDialog';
import { CredentialsDialog } from './CredentialsDialog';
import { IngSignInDialog } from './IngSignInDialog';
import { RemoveBankDialog } from './RemoveBankDialog';
import { RenameDialog } from './RenameDialog';
import { RowMenuAction } from './RowMenuAction';

type RowDialog = 'signIn' | 'credentials' | 'automaticSync' | 'rename' | 'remove';

interface BankLoginRowProps {
  readonly login: BankLogin;
  /** Choose accounts: starts a listing of the login, then opens the choice. */
  readonly onChooseAccounts: (loginId: string) => void;
  /** Whether that listing start is in flight for this login. */
  readonly listingPending: boolean;
  /** The message of a listing start that failed for this login. */
  readonly listingFailure: string | undefined;
  /** Drops that failure: a later run of the login starts. */
  readonly onClearListingFailure: () => void;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "2 accounts", "1 depot", "last sync 14 Dec 2026, 06:00": the parts of the row's summary line; the badge already names the bank. */
function summaryPartsOf(login: BankLogin, locale: string): readonly string[] {
  const items =
    login.accounts.length === 0 && login.depots.length === 0
      ? ['No accounts chosen']
      : [
          ...(login.accounts.length === 0 ? [] : [plural(login.accounts.length, 'account', 'accounts')]),
          ...(login.depots.length === 0 ? [] : [plural(login.depots.length, 'depot', 'depots')]),
        ];
  const finishedAt = login.lastRun?.finishedAt ?? null;
  const lastSync = finishedAt === null ? [] : [`last sync ${formatInstant(finishedAt, locale)}`];
  return [...items, ...lastSync];
}

type RowAction = Exclude<PrimaryAction, 'none'>;

/** The primary button's label, and while its request runs, the running action's; the dialogs' actions never run here. */
const primaryLabels: Readonly<Record<RowAction, { readonly idle: string; readonly busy: string }>> = {
  signIn: { idle: 'Sign in to ING', busy: 'Sign in to ING' },
  addLogin: { idle: 'Add login', busy: 'Add login' },
  recover: { idle: 'Recover', busy: 'Recovering' },
  syncNow: { idle: 'Sync now', busy: 'Starting sync' },
  chooseAccounts: { idle: 'Choose accounts', busy: 'Starting listing' },
};

/** One bank login on the Banks and sync tab: its state, its next action, its menu and its dialogs. */
export function BankLoginRow({ login, onChooseAccounts, listingPending, listingFailure, onClearListingFailure }: BankLoginRowProps) {
  const locale = useLocale();
  const titleId = useId();
  const [dialog, setDialog] = useState<RowDialog | null>(null);
  const [recovered, setRecovered] = useState(false);
  // A dialog chosen in the menu opens once the menu has closed and given focus back to its
  // trigger, so the dialog returns focus there when it closes.
  const menuChoice = useRef<RowDialog | null>(null);
  const sync = useSyncNow();
  const recover = useRecoverBankLogin();

  const action = primaryActionOf(login);
  const state = syncStateOf(login);
  const webSignInLine = webSignInLineOf(login, locale);
  const busy = sync.isPending || recover.isPending || listingPending;
  const pending: Readonly<Record<RowAction, boolean>> = {
    signIn: false,
    addLogin: false,
    recover: recover.isPending,
    syncNow: sync.isPending,
    chooseAccounts: listingPending,
  };
  const ownFailure = sync.isError ? sync.error : recover.isError ? recover.error : undefined;
  const failure = ownFailure === undefined ? listingFailure : messageFor(reasonOf(ownFailure));

  const syncNow = () => {
    recover.reset();
    onClearListingFailure();
    sync.mutate(login.id);
  };
  const chooseAccounts = () => {
    sync.reset();
    recover.reset();
    onChooseAccounts(login.id);
  };
  const runAction: Readonly<Record<RowAction, () => void>> = {
    signIn: () => setDialog('signIn'),
    addLogin: () => setDialog('credentials'),
    recover: () => {
      sync.reset();
      onClearListingFailure();
      recover.mutate(login.id, {
        onSuccess: (result) => {
          if (result !== 'recovered') return;
          setRecovered(true);
          setDialog('signIn');
        },
      });
    },
    syncNow,
    chooseAccounts,
  };
  const openDialog = (next: RowDialog | null) => {
    if (next === null) setRecovered(false);
    setDialog(next);
  };
  const dialogProps = (kind: RowDialog) => ({
    login,
    open: dialog === kind,
    onOpenChange: (open: boolean) => openDialog(open ? kind : null),
  });

  // The list item carries the ul's divider, so `Item` stays a plain row inside it.
  return (
    <li aria-labelledby={titleId}>
      <Item>
        <ItemMedia>
          <span
            aria-hidden="true"
            className="flex size-8 items-center justify-center rounded-md bg-secondary text-xs font-semibold text-secondary-foreground"
          >
            ING
          </span>
        </ItemMedia>
        <ItemContent>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ItemTitle id={titleId}>{login.label}</ItemTitle>
            <SyncStateBadge state={state.state} label={syncLabelOf(state, new Date(), locale)} />
          </div>
          <ItemDescription>
            {/* The line wraps only between parts, and a no-break space keeps each dot with the part before it. */}
            {summaryPartsOf(login, locale).map((part, index) => (
              <Fragment key={part}>
                {index === 0 ? null : '\u00a0· '}
                <span className="whitespace-nowrap">{part}</span>
              </Fragment>
            ))}
          </ItemDescription>
          <ItemDescription>{automaticSyncLineOf(login)}</ItemDescription>
          {webSignInLine === null ? null : <ItemDescription>{webSignInLine}</ItemDescription>}
        </ItemContent>
        {/* On a phone the actions take their own line under the text, so the text keeps the row's width. */}
        <ItemActions className="@max-md/main:ml-11 @max-md/main:basis-full">
          {/* While busy the button stays focusable: a disabled button loses the focus, and Recover's dialog returns it here. */}
          {action === 'none' ? null : (
            <Button
              type="button"
              size="sm"
              variant={action === 'syncNow' || action === 'chooseAccounts' ? 'outline' : 'default'}
              aria-disabled={busy || undefined}
              onClick={busy ? undefined : runAction[action]}
            >
              {pending[action] ? (
                <Spinner aria-hidden="true" />
              ) : action === 'syncNow' ? (
                <RefreshCwIcon aria-hidden="true" strokeWidth={1.75} />
              ) : null}
              {pending[action] ? primaryLabels[action].busy : primaryLabels[action].idle}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${login.label}`}>
                <EllipsisIcon aria-hidden="true" strokeWidth={1.75} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-52"
              onCloseAutoFocus={() => {
                const next = menuChoice.current;
                menuChoice.current = null;
                if (next !== null) openDialog(next);
              }}
            >
              <RowMenuAction icon={RefreshCwIcon} label="Sync now" onSelect={syncNow} />
              <RowMenuAction icon={WalletIcon} label="Choose accounts" onSelect={chooseAccounts} />
              <RowMenuAction icon={ClockIcon} label="Automatic sync…" onSelect={() => (menuChoice.current = 'automaticSync')} />
              <RowMenuAction icon={KeyRoundIcon} label="Change login" onSelect={() => (menuChoice.current = 'credentials')} />
              <RowMenuAction icon={PencilIcon} label="Rename" onSelect={() => (menuChoice.current = 'rename')} />
              <DropdownMenuSeparator />
              <RowMenuAction icon={Trash2Icon} label="Remove bank" destructive onSelect={() => (menuChoice.current = 'remove')} />
            </DropdownMenuContent>
          </DropdownMenu>
        </ItemActions>
        {failure === undefined ? null : (
          <div className="basis-full">
            <FailureAlert message={failure} />
          </div>
        )}
      </Item>
      <IngSignInDialog {...dialogProps('signIn')} recovered={recovered} onChangeLogin={() => openDialog('credentials')} />
      <CredentialsDialog {...dialogProps('credentials')} />
      <AutomaticSyncDialog {...dialogProps('automaticSync')} />
      <RenameDialog {...dialogProps('rename')} />
      <RemoveBankDialog {...dialogProps('remove')} />
    </li>
  );
}

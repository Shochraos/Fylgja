import { ClockIcon, LandmarkIcon, TriangleAlertIcon, UsersIcon, WalletIcon } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { CredentialsDialog } from '@/components/settings/banks/CredentialsDialog';
import { IngSignInDialog } from '@/components/settings/banks/IngSignInDialog';
import { LoginActionButton } from '@/components/settings/banks/LoginActionButton';
import { UpdateBalancesDialog } from '@/components/settings/banks/UpdateBalancesDialog';
import { SyncStateBadge } from '@/components/shell/SyncStateBadge';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { type LoginListing, useBankLoginAction } from '@/hooks/use-bank-login-action';
import { bankGroupLabel } from '@/lib/bank-group-label';
import { initialsOf, unbankedTitle } from '@/lib/bank-initials';
import { webSignInLineOf } from '@/lib/bank-login-action';
import type { Overview } from '@/lib/dashboard-reads';
import { formatRelative } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import type { ManualGroup as ManualListingGroup } from '@/lib/manual-groups';
import { useShownAmount } from '@/lib/shown-amount';
import { type BankLogin, syncLabelOf, syncStateOf } from '@/lib/sync-state';
import { AccountItem, type OverviewItem } from './AccountItem';

// The groups of the dashboard's banks card: a bank login the user holds (its
// sync state and next action), a bank group without such a login (read-only),
// a manual bank (Update balances) and the items another user shares. At the
// banks card's small size step, or without room for the rows, each group shows
// its header, notice and action without its account rows.

type Amount = { readonly amountMinor: string; readonly currency: string };

interface GroupFrameProps {
  readonly label: string;
  /** A short monogram or an icon in the group's square. */
  readonly mark: ReactNode;
  readonly badge?: ReactNode;
  /** A line beside the label: who shares the items. */
  readonly byline?: string;
  readonly subtotals: readonly Amount[];
  readonly action?: ReactNode;
  /** A notice under the header: the approval alert or a failed action. */
  readonly notice?: ReactNode;
  /** The account rows; empty when the card shows banks only. */
  readonly items: readonly OverviewItem[];
}

function GroupFrame({ label, mark, badge, byline, subtotals, action, notice, items }: GroupFrameProps) {
  const titleId = useId();
  const shown = useShownAmount();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      {/* The subtotal keeps the right edge on every width; the label and its badge wrap beside it. */}
      <div className="flex items-center gap-3 px-5">
        <span
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-secondary text-xs font-semibold text-secondary-foreground"
        >
          {mark}
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h3 id={titleId} className="font-semibold">
            {label}
          </h3>
          {badge}
          {byline === undefined ? null : <span className="text-sm text-muted-foreground">{byline}</span>}
        </div>
        {subtotals.length === 0 ? null : (
          <div className="flex shrink-0 flex-col items-end">
            {subtotals.map(({ amountMinor, currency }) => (
              <span key={currency} className="font-semibold tabular-nums">
                {shown(amountMinor, currency)}
              </span>
            ))}
          </div>
        )}
      </div>
      {notice === undefined || notice === null ? null : <div className="px-5">{notice}</div>}
      {items.length === 0 ? null : (
        <ul data-full-form="" className="flex flex-col px-2">
          {items.map((item) => (
            <AccountItem key={item.id} item={item} />
          ))}
        </ul>
      )}
      {action === undefined || action === null ? null : <div className="flex justify-end px-5">{action}</div>}
    </section>
  );
}

/** The approval alert's title: an approval the bank waits for, or the overdue online-banking sign-in. */
function approvalTitleOf(login: BankLogin, locale: string): string {
  const approval = `${login.label} is waiting for your approval`;
  if (login.approvalNeededSince !== null || login.lastRun?.result === 'actionRequired') return approval;
  return webSignInLineOf(login, locale) ?? approval;
}

type BankGroupData = Overview['banks'][number];

/** What every group takes: whether it lists its account rows. */
interface GroupRows {
  /** `false` where the banks card shows no account rows: the group shows its header, notice and action only. */
  readonly rows: boolean;
}

interface HeldLoginGroupProps extends GroupRows {
  readonly group: BankGroupData;
  /** The login from the bank-login list, which the header and the sidebar read too. */
  readonly login: BankLogin;
  readonly listing: LoginListing;
}

/** A bank login the user holds: its sync state, its subtotal, its items and its next action. */
export function HeldLoginGroup({ group, login, listing, rows }: HeldLoginGroupProps) {
  const locale = useLocale();
  const wiring = useBankLoginAction(login, listing);
  const state = syncStateOf(login);
  const approval = state.state === 'approvalNeeded';
  const button = <LoginActionButton wiring={wiring} emphasis={approval} />;
  const notice =
    approval || wiring.failure !== undefined ? (
      <div className="flex flex-col gap-2">
        {approval ? (
          <Alert variant="warning" role="status">
            <TriangleAlertIcon aria-hidden="true" strokeWidth={1.75} />
            <AlertTitle>{approvalTitleOf(login, locale)}</AlertTitle>
            {wiring.action === 'none' ? null : <div className="col-start-2 mt-2">{button}</div>}
          </Alert>
        ) : null}
        {wiring.failure === undefined ? null : <FailureAlert message={wiring.failure} />}
      </div>
    ) : null;

  return (
    <>
      <GroupFrame
        label={login.label}
        mark="ING"
        badge={<SyncStateBadge state={state.state} label={syncLabelOf(state, new Date(), locale)} />}
        subtotals={group.subtotals}
        action={approval || wiring.action === 'none' ? null : button}
        notice={notice}
        items={rows ? group.items : []}
      />
      <IngSignInDialog
        {...wiring.dialogProps('signIn')}
        recovered={wiring.recovered}
        onChangeLogin={() => wiring.openDialog('credentials')}
      />
      <CredentialsDialog {...wiring.dialogProps('credentials')} />
    </>
  );
}

/** Items of a login the user does not hold (another user syncs them): a label, a read-only badge, no action. */
export function LoginlessGroup({ group, rows }: { readonly group: BankGroupData } & GroupRows) {
  const locale = useLocale();
  const label = bankGroupLabel(group);
  const synced = group.lastCompleteSync;
  return (
    <GroupFrame
      label={label}
      mark={label === 'ING' ? 'ING' : <LandmarkIcon className="size-4" strokeWidth={1.75} />}
      badge={
        synced === null ? (
          <Badge variant="outline">
            <ClockIcon aria-hidden="true" strokeWidth={1.75} />
            Never synced
          </Badge>
        ) : (
          <Badge variant="outline">Synced {formatRelative(synced, new Date(), locale)}</Badge>
        )
      }
      subtotals={group.subtotals}
      items={rows ? group.items : []}
    />
  );
}

interface ManualBankGroupProps extends GroupRows {
  readonly group: Overview['manual'][number];
  /** The same bank in the manual-account list, which Update balances edits; absent while it has no account. */
  readonly listed: ManualListingGroup | undefined;
}

/** A manual bank, or the manual accounts under no bank: the Manual badge and Update balances. */
export function ManualBankGroup({ group, listed, rows }: ManualBankGroupProps) {
  const [updating, setUpdating] = useState(false);
  const { bank } = group;
  const canUpdate = listed !== undefined && listed.accounts.length > 0;
  return (
    <>
      <GroupFrame
        label={bank?.name ?? unbankedTitle}
        mark={bank === null ? <WalletIcon className="size-4" strokeWidth={1.75} /> : initialsOf(bank.name)}
        badge={<Badge variant="outline">Manual</Badge>}
        subtotals={group.subtotals}
        action={
          canUpdate ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setUpdating(true)}>
              Update balances
            </Button>
          ) : null
        }
        items={rows ? group.items : []}
      />
      {canUpdate ? (
        // A save reads the figures again itself (`useSaveBalances`), so closing the dialog reads nothing.
        <UpdateBalancesDialog group={listed} open={updating} onOpenChange={setUpdating} />
      ) : null}
    </>
  );
}

/** The items one other user shares with the signed-in user. */
export function SharedGroup({ group, rows }: { readonly group: Overview['shared'][number] } & GroupRows) {
  return (
    <GroupFrame
      label="Shared with you"
      mark={<UsersIcon className="size-4" strokeWidth={1.75} />}
      {...(group.sharedBy === null ? {} : { byline: group.sharedBy.displayName })}
      subtotals={[]}
      items={rows ? group.items : []}
    />
  );
}

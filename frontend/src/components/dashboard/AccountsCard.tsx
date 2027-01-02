import { PlusIcon } from 'lucide-react';
import { Fragment, type ReactNode, useCallback, useId, useRef } from 'react';
import { useFullForm } from '@/components/layout/card-room';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { CardAction, CardContent, CardHeader } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { FocusReturnContext } from '@/hooks/focus-return';
import type { ChooseAccounts } from '@/hooks/use-choose-accounts';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useBankLogins } from '@/lib/bank-logins';
import type { Overview } from '@/lib/dashboard-reads';
import { useManualAccounts } from '@/lib/manual-banks';
import { type ManualGroup, manualGroupsOf } from '@/lib/manual-groups';
import type { BankLogin } from '@/lib/sync-state';
import { HeldLoginGroup, LoginlessGroup, ManualBankGroup, SharedGroup } from './BankGroup';

// The dashboard's banks and accounts: one group per bank group of the
// overview, then each manual bank, then what others share. Figures come from
// the overview; sync state and actions from the bank-login list the header
// polls too, so both always agree (ruling 6). The small size step, and a set
// height without room for more, list the groups with their totals and actions
// but no account rows.

interface AccountsCardProps {
  readonly overview: Overview;
  /** `overview` is still the answer from before the last option change, and the groups' totals may change. */
  readonly stale: boolean;
  /** Opens the page's Add bank dialog, which leads on to Choose accounts. */
  readonly onAddBank: () => void;
  /** The page's Choose accounts flow, whose dialog lives in the route. */
  readonly choice: ChooseAccounts;
  /** The card's size step: 0 shows the groups without their account rows. */
  readonly step: number;
}

export function AccountsCard({ overview, stale, onAddBank, choice, step }: AccountsCardProps) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // A dialog whose opener left (Recover turning into the sign-in dialog) hands focus to the heading.
  const focusHeading = useCallback(() => heading.current?.focus(), []);
  const logins = useBankLogins();
  const manual = useManualAccounts();

  return (
    <FocusReturnContext value={focusHeading}>
      <GridCard
        labelledBy={headingId}
        busy={stale}
        header={
          <CardHeader>
            <h2 id={headingId} ref={heading} tabIndex={-1} className="text-base leading-snug font-semibold outline-none">
              Banks and accounts
            </h2>
            <CardAction>
              <Button type="button" size="sm" variant="outline" onClick={onAddBank}>
                <PlusIcon aria-hidden="true" strokeWidth={1.75} />
                Add bank
              </Button>
            </CardAction>
          </CardHeader>
        }
      >
        {logins.data !== undefined && manual.data !== undefined ? (
          <Groups overview={overview} logins={logins.data} manual={manualGroupsOf(manual.data)} choice={choice} rows={step > 0} />
        ) : logins.isError || manual.isError ? (
          <CardContent>
            <ErrorAlert
              title="Banks and accounts could not be loaded"
              message={messageFor(reasonOf(logins.error ?? manual.error))}
              onRetry={() => {
                if (logins.isError) void logins.refetch();
                if (manual.isError) void manual.refetch();
              }}
            />
          </CardContent>
        ) : (
          <CardContent>
            <div role="status" aria-busy="true" aria-label="Banks and accounts, loading" className="flex flex-col gap-3">
              <Skeleton className="h-8 w-1/2" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          </CardContent>
        )}
      </GridCard>
    </FocusReturnContext>
  );
}

interface GroupsProps {
  readonly overview: Overview;
  readonly logins: readonly BankLogin[];
  readonly manual: readonly ManualGroup[];
  readonly choice: ChooseAccounts;
  /** Whether each group lists its account rows, where they fit. */
  readonly rows: boolean;
}

function Groups({ overview, logins, manual, choice, rows: listed }: GroupsProps) {
  const accounts = [...overview.banks, ...overview.manual, ...overview.shared].reduce((sum, { items }) => sum + items.length, 0);
  // The gap above the first rows, and the height of a row, in pixels.
  const fits = useFullForm(8 + Math.min(accounts, 2) * 48);
  const rows = listed && fits;
  const groups: { readonly key: string; readonly node: ReactNode }[] = [
    ...overview.banks.map((group, index) => {
      const login = group.id === null ? undefined : logins.find(({ id }) => id === group.id);
      const key = group.id ?? `code-${'bankCode' in group ? group.bankCode : index}`;
      return {
        key,
        node:
          login === undefined ? (
            <LoginlessGroup group={group} rows={rows} />
          ) : (
            <HeldLoginGroup
              group={group}
              login={login}
              rows={rows}
              listing={{
                pending: choice.pendingFor(login.id),
                failure: choice.failureOf(login.id),
                clearFailure: () => choice.clearFailureOf(login.id),
                chooseAccounts: choice.chooseAccounts,
              }}
            />
          ),
      };
    }),
    ...overview.manual.map((group) => ({
      key: `manual-${group.bank?.id ?? 'none'}`,
      node: (
        <ManualBankGroup group={group} listed={manual.find(({ bank }) => (bank?.id ?? null) === (group.bank?.id ?? null))} rows={rows} />
      ),
    })),
    ...overview.shared.map((group, index) => ({
      key: `shared-${group.sharedBy?.username ?? index}`,
      node: <SharedGroup group={group} rows={rows} />,
    })),
  ];

  return (
    <div className="flex flex-col gap-4">
      {groups.map(({ key, node }, index) => (
        <Fragment key={key}>
          {index === 0 ? null : <Separator />}
          {node}
        </Fragment>
      ))}
    </div>
  );
}

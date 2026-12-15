import { LandmarkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { EmptyState } from '@/components/states/EmptyState';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import type { useBankLogins } from '@/lib/bank-logins';
import type { useManualAccounts } from '@/lib/manual-banks';
import { manualGroupsOf } from '@/lib/manual-groups';
import type { BankLogin } from '@/lib/sync-state';
import { ManualBankRow } from './ManualBankRow';

interface BankConnectionListProps {
  readonly logins: ReturnType<typeof useBankLogins>;
  readonly manual: ReturnType<typeof useManualAccounts>;
  readonly addBank: ReactNode;
  readonly renderLogin: (login: BankLogin) => ReactNode;
}

/**
 * The card's body: the bank logins, then the manual banks; or, while they
 * load, failed or are none, what stands in for them. Each list loads and
 * fails on its own.
 */
export function BankConnectionList({ logins, manual, addBank, renderLogin }: BankConnectionListProps) {
  if (logins.data === undefined) {
    if (logins.isError) {
      return (
        <div className="px-5">
          <ErrorAlert
            title="Bank connections could not be loaded"
            message={messageFor(reasonOf(logins.error))}
            onRetry={() => void logins.refetch()}
          />
        </div>
      );
    }
    return (
      <div role="status" aria-label="Bank connections, loading" className="flex flex-col gap-3 px-5">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }
  const groups = manual.data === undefined ? [] : manualGroupsOf(manual.data);
  const manualFailed = manual.data === undefined && manual.isError;
  if (logins.data.length === 0 && groups.length === 0 && manual.data !== undefined) {
    return (
      <EmptyState
        icon={LandmarkIcon}
        title="No bank connected yet"
        description="Add your bank to see your balances and transactions here. Finance Tracker only reads them."
        action={addBank}
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {logins.data.length === 0 && groups.length === 0 && !manual.isPending ? null : (
        <ul className="flex flex-col divide-y px-2">
          {logins.data.map(renderLogin)}
          {groups.map((group) => (
            <ManualBankRow key={group.bank?.id ?? 'unbanked'} group={group} />
          ))}
          {manual.isPending ? (
            <li role="status" aria-label="Manual banks, loading" className="px-3 py-2.5">
              <Skeleton className="h-12 w-full" />
            </li>
          ) : null}
        </ul>
      )}
      {manualFailed ? (
        <div className="px-5">
          <ErrorAlert
            title="Manual banks could not be loaded"
            message={messageFor(reasonOf(manual.error))}
            onRetry={() => void manual.refetch()}
          />
        </div>
      ) : null}
    </div>
  );
}

import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { useId } from 'react';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { atStep, recentLimits } from '@/lib/card-layout/card-steps';
import { type Overview, useCategories, useRecentTransactions } from '@/lib/dashboard-reads';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { TransactionEntries } from './TransactionEntries';

// The dashboard's recent transactions: the newest entries of the accounts the
// user owns or co-owns (`TransactionEntries`), and this month's count of
// bookings without a category. The size step sets how many entries it asks for.

interface RecentTransactionsCardProps {
  /** The overview the page already read; it tells whether any owned account was ever read completely. */
  readonly overview: Overview;
  /** The card's size step: 5, 10 or 20 entries. */
  readonly step: number;
}

export function RecentTransactionsCard({ overview, step }: RecentTransactionsCardProps) {
  const headingId = useId();
  const transactions = useRecentTransactions(atStep(recentLimits, step));
  const categories = useCategories();
  const uncategorized = transactions.data?.uncategorized ?? 0;

  return (
    <GridCard
      labelledBy={headingId}
      header={
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Recent transactions
          </h2>
          {uncategorized > 0 ? (
            <>
              <CardDescription>{uncategorized} still need a category</CardDescription>
              <CardAction>
                <Button asChild size="sm" variant="ghost" className="-mr-2">
                  <Link to="/categories">
                    Categorize
                    <ArrowRightIcon aria-hidden="true" strokeWidth={1.75} />
                  </Link>
                </Button>
              </CardAction>
            </>
          ) : null}
        </CardHeader>
      }
    >
      {transactions.data !== undefined && categories.data !== undefined ? (
        <TransactionEntries
          entries={transactions.data.transactions}
          categories={categories.data}
          synced={ownedBankAccounts(overview).some((item) => item.lastCompleteSync !== null)}
        />
      ) : transactions.isError || categories.isError ? (
        <CardContent>
          <ErrorAlert
            title="Recent transactions could not be loaded"
            message={messageFor(reasonOf(transactions.error ?? categories.error))}
            onRetry={() => {
              if (transactions.isError) void transactions.refetch();
              if (categories.isError) void categories.refetch();
            }}
          />
        </CardContent>
      ) : (
        <CardContent>
          <div role="status" aria-busy="true" aria-label="Recent transactions, loading" className="flex flex-col gap-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        </CardContent>
      )}
    </GridCard>
  );
}

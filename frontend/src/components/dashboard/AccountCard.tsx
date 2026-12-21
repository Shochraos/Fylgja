import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { Fragment, useId } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { AccountCardAccount } from '@/lib/account-card-accounts';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { accountEntryLimits, atStep } from '@/lib/card-layout/card-steps';
import {
  type CashBalance,
  type Categories,
  type RecentTransactions,
  useCashBalance,
  useCategories,
  useRecentTransactions,
} from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { chartDays, monthTrend } from '@/lib/month-trend';
import { AfterPendingLine } from './AfterPendingLine';
import { BalanceTrendChart } from './BalanceTrendChart';
import { HeadlineAmount } from './HeadlineAmount';
import { TransactionEntries } from './TransactionEntries';
import { useTrendFinding } from './trend-finding';

// The dashboard's Account card: one bank account the user owns, with the
// overview's balance (the figure the banks card shows), this month's balance
// line without projection or comparison, and its newest entries. The size
// step sets how many entries it asks for.

interface AccountCardProps {
  readonly account: AccountCardAccount;
  /** The card's size step: 3, 5 or 10 entries. */
  readonly step: number;
}

export function AccountCard({ account, step }: AccountCardProps) {
  const headingId = useId();
  const today = todayInBerlin();
  const accounts = [account.id];
  const cash = useCashBalance(today.slice(0, 7), accounts);
  const transactions = useRecentTransactions(atStep(accountEntryLimits, step), accounts);
  const categories = useCategories();
  const reads = [cash, transactions, categories];
  const failed = reads.find((read) => read.isError);

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            {account.label}
          </h2>
          <CardDescription>
            {/* The line wraps only between parts, and a no-break space keeps each dot with the part before it. */}
            {account.detailParts.map((part, index) => (
              <Fragment key={part}>
                {index === 0 ? null : '\u00a0· '}
                <span className="whitespace-nowrap">{part}</span>
              </Fragment>
            ))}
          </CardDescription>
          <CardAction>
            <Button asChild size="sm" variant="ghost" className="-mr-2">
              <Link to="/categories">
                All transactions
                <ArrowRightIcon aria-hidden="true" strokeWidth={1.75} />
              </Link>
            </Button>
          </CardAction>
        </CardHeader>
        {cash.data !== undefined && transactions.data !== undefined && categories.data !== undefined ? (
          <AccountBody
            account={account}
            cash={cash.data}
            entries={transactions.data.transactions}
            categories={categories.data}
            today={today}
          />
        ) : failed !== undefined ? (
          <CardContent>
            <ErrorAlert
              title="Account could not be loaded"
              message={messageFor(reasonOf(failed.error))}
              onRetry={() => {
                for (const read of reads) if (read.isError) void read.refetch();
              }}
            />
          </CardContent>
        ) : (
          <CardContent>
            <div role="status" aria-busy="true" aria-label={`${account.label}, loading`} className="flex flex-col gap-3">
              <Skeleton className="h-8 w-40" />
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          </CardContent>
        )}
      </Card>
    </section>
  );
}

interface AccountBodyProps {
  readonly account: AccountCardAccount;
  readonly cash: CashBalance;
  readonly entries: RecentTransactions['transactions'];
  readonly categories: Categories;
  readonly today: string;
}

/** The balance, the month line once the month has a balance, and the entries; an account never read says so once. */
function AccountBody({ account, cash, entries, categories, today }: AccountBodyProps) {
  const locale = useLocale();
  const trend = monthTrend(cash, today);
  const label = useTrendFinding(account.label, cash, trend, today);
  const { balance, afterPending } = account.account;
  const balanceDay = balance === null ? null : todayInBerlin(new Date(balance.observedAt));
  const day = (iso: string) => formatDay(iso, locale, today);
  const { currency } = cash;

  return (
    <>
      {balance === null && label === null ? null : (
        <CardContent>
          <div className="flex flex-col gap-4">
            {balance === null ? null : (
              <div>
                <HeadlineAmount amountMinor={balance.amountMinor} currency={balance.currency} />
                <p className="mt-2 text-sm text-muted-foreground">
                  {balanceDay !== null && balanceDay < today ? `as of ${day(balanceDay)}` : `Today, ${day(today)}`}
                </p>
                {afterPending === null ? null : (
                  <AfterPendingLine amountMinor={afterPending.amountMinor} currency={afterPending.currency} />
                )}
              </div>
            )}
            {label === null || currency === null ? null : (
              <BalanceTrendChart
                cash={{ ...cash, currency, days: chartDays(cash, today) }}
                today={today}
                compare={false}
                shadeWeekends={false}
                previousLabel=""
                label={label}
                projection={null}
                heightClassName="h-28"
              />
            )}
          </div>
        </CardContent>
      )}
      <TransactionEntries
        entries={entries}
        categories={categories}
        synced={account.account.lastCompleteSync !== null}
        showAccount={false}
      />
    </>
  );
}

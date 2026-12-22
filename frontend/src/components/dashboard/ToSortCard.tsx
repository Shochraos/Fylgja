import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { useId } from 'react';
import { CoverageNote } from '@/components/categories/CoverageNote';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { useTransactionsPage } from '@/lib/category-reads';
import type { Overview } from '@/lib/dashboard-reads';
import { useLocale } from '@/lib/locale';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { coverage } from '@/lib/spending-coverage';
import { monthDays } from '@/lib/spending-periods';
import { TransactionEntries } from './TransactionEntries';

// The dashboard's To sort card: how many of this month's bookings have no
// category, as the Categories table counts them, with a link to that table. The
// large size also lists the newest of them.

/** The bookings the large size lists. */
const listedBookings = 5;

interface ToSortCardProps {
  /** The overview the page already read: the owned accounts and their sync coverage. */
  readonly overview: Overview;
  /** The card's size step: the count, or the count and the newest bookings. */
  readonly step: number;
}

export function ToSortCard({ overview, step }: ToSortCardProps) {
  const headingId = useId();
  const locale = useLocale();
  const today = todayInBerlin();
  const month = monthDays(today.slice(0, 7));
  const bookings = useTransactionsPage({
    ...month,
    accounts: null,
    search: '',
    filter: 'uncategorized',
    sort: 'newest',
    page: 1,
    limit: listedBookings,
  });
  const count = bookings.data?.uncategorized;

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            To sort
          </h2>
          {count === undefined || count === 0 ? null : (
            <CardAction>
              <Button asChild size="sm" variant="ghost" className="-mr-2">
                <Link to="/categories" search={{ filter: 'uncategorized' }}>
                  Sort them
                  <ArrowRightIcon aria-hidden="true" strokeWidth={1.75} />
                </Link>
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          {count !== undefined ? (
            <div className="flex flex-col gap-3">
              {count === 0 ? (
                <p className="text-sm text-muted-foreground">Every booking has a category</p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  <span className="text-3xl leading-none font-semibold tracking-tight text-foreground tabular-nums">
                    {new Intl.NumberFormat(locale).format(count)}
                  </span>{' '}
                  {count === 1 ? 'booking' : 'bookings'} without a category
                </p>
              )}
              <CoverageNote coverage={coverage(ownedBankAccounts(overview), month, today)} today={today} />
            </div>
          ) : bookings.isError ? (
            <ErrorAlert
              title="Bookings to sort could not be loaded"
              message={messageFor(reasonOf(bookings.error))}
              onRetry={() => void bookings.refetch()}
            />
          ) : (
            <div role="status" aria-busy="true" aria-label="To sort, loading" className="flex flex-col gap-3">
              <Skeleton className="h-8 w-48" />
              {step > 0 ? <Skeleton className="h-64 w-full" /> : null}
            </div>
          )}
        </CardContent>
        {step > 0 && bookings.data !== undefined && bookings.data.transactions.length > 0 ? (
          <TransactionEntries entries={bookings.data.transactions} categories={null} synced />
        ) : null}
      </Card>
    </section>
  );
}

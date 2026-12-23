import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { type ReactNode, useId, useRef } from 'react';
import { CoverageNote } from '@/components/categories/CoverageNote';
import { SuggestionChip } from '@/components/categories/SuggestionChip';
import { useFullForm } from '@/components/layout/card-room';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { CardAction, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useRowFocus } from '@/hooks/use-row-focus';
import { reasonOf } from '@/lib/api-errors';
import { assignedRow, useCategoryAssignment } from '@/lib/assignment-undo';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type TransactionEntry, useCategories, useTransactionsPage } from '@/lib/category-reads';
import type { Overview } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { coverage } from '@/lib/spending-coverage';
import { monthDays } from '@/lib/spending-periods';
import { TransactionEntries } from './TransactionEntries';

// The dashboard's To sort card: how many of this month's bookings have no
// category, as the Categories table counts them, with a link to that table. The
// large size also lists the newest of them, each with its suggested category,
// and so does a set height with room for the list.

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
  const large = step > 0;
  const categories = useCategories(large).data?.categories ?? [];
  const heading = useRef<HTMLHeadingElement>(null);
  const rowFocus = useRowFocus(
    heading,
    bookings.data?.transactions.flatMap((entry) => (entry.kind === 'booked' ? [entry.id] : [])),
  );
  const assignment = useCategoryAssignment(categories, rowFocus.focusFirst);
  const suggestionOf = (entry: TransactionEntry) => {
    if (entry.kind !== 'booked') return null;
    const suggested = categories.find(({ id }) => id === entry.suggestedCategoryId);
    if (suggested === undefined) return null;
    return (
      <SuggestionChip
        booking={entry.id}
        row={`${entry.description ?? 'No description'}, ${formatDay(entry.bookingDate, locale, today)}`}
        category={suggested}
        busy={assignment.saving(entry.id)}
        onAccept={() => rowFocus.follow(entry.id, assignment.move([assignedRow(entry)], suggested))}
      />
    );
  };

  return (
    <GridCard
      labelledBy={headingId}
      header={
        <CardHeader>
          {/* The scroll margin keeps the card's top edge below the page header. */}
          <h2 id={headingId} ref={heading} tabIndex={-1} className="scroll-mt-24 text-base leading-snug font-semibold outline-none">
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
      }
    >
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
            {large ? <Skeleton className="h-64 w-full set-height:hidden" /> : null}
          </div>
        )}
      </CardContent>
      {large && bookings.data !== undefined && bookings.data.transactions.length > 0 ? (
        <NewestBookings entries={bookings.data.transactions} below={suggestionOf} />
      ) : null}
    </GridCard>
  );
}

interface NewestBookingsProps {
  readonly entries: readonly TransactionEntry[];
  /** A booking's suggested category. */
  readonly below: (entry: TransactionEntry) => ReactNode;
}

/** The list below the count, while the card has room for its first two rows. */
function NewestBookings({ entries, below }: NewestBookingsProps) {
  // The gap above the list, and the height of a row of one line and its day, in pixels.
  const fits = useFullForm(16 + Math.min(entries.length, 2) * 56);
  if (!fits) return null;
  return (
    <div data-full-form="">
      <TransactionEntries entries={entries} categories={null} synced below={below} />
    </div>
  );
}

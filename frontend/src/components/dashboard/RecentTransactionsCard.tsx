import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { Fragment, type ReactNode, useId } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type Categories, type Overview, type RecentTransactions, useCategories, useRecentTransactions } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

// The dashboard's recent transactions: the newest entries of the accounts the
// user owns or co-owns, booked and pending together in the order the API
// answers, and this month's count of bookings without a category.

type Entry = RecentTransactions['transactions'][number];
type BankAccount = Extract<Overview['banks'][number]['items'][number], { kind: 'account' }>;

/** The bank accounts the user owns or co-owns: only those have bookings the card may list. */
function ownedBankAccounts(overview: Overview): BankAccount[] {
  return [...overview.banks.flatMap((group) => group.items), ...overview.shared.flatMap((group) => group.items)].filter(
    (item): item is BankAccount => item.kind === 'account' && item.role === 'owner',
  );
}

/** Whether the card shows at all: without an owned bank account the route has nothing it may list. */
export function ownsBankAccount(overview: Overview): boolean {
  return ownedBankAccounts(overview).length > 0;
}

interface RecentTransactionsCardProps {
  /** The overview the page already read; it tells whether any owned account was ever read completely. */
  readonly overview: Overview;
}

export function RecentTransactionsCard({ overview }: RecentTransactionsCardProps) {
  const headingId = useId();
  const transactions = useRecentTransactions();
  const categories = useCategories();
  const uncategorized = transactions.data?.uncategorized ?? 0;

  return (
    <section aria-labelledby={headingId}>
      <Card>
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
        {transactions.data !== undefined && categories.data !== undefined ? (
          <Entries entries={transactions.data.transactions} categories={categories.data} overview={overview} />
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
      </Card>
    </section>
  );
}

interface EntriesProps {
  readonly entries: readonly Entry[];
  readonly categories: Categories;
  readonly overview: Overview;
}

function Entries({ entries, categories, overview }: EntriesProps) {
  if (entries.length === 0) {
    const synced = ownedBankAccounts(overview).some((item) => item.lastCompleteSync !== null);
    return (
      <CardContent>
        <p className="text-sm text-muted-foreground">{synced ? 'No transactions yet.' : 'Not synced yet.'}</p>
      </CardContent>
    );
  }
  const names = new Map(categories.categories.map(({ id, name }) => [id, name]));
  return (
    <ul className="flex flex-col px-2">
      {entries.map((entry) => (
        <EntryRow key={entryKey(entry)} entry={entry} names={names} />
      ))}
    </ul>
  );
}

function entryKey(entry: Entry): string {
  return entry.kind === 'booked' ? entry.id : `pending-${entry.account.id}-${entry.position}`;
}

/** The day an entry belongs to: a pending entry without a booking date takes its value date. */
function dayOf(entry: Entry): string | null {
  return entry.bookingDate ?? entry.valueDate;
}

/**
 * The parts of a row's second line: its day, its account and, for a booking,
 * its category or the warning that it has none.
 */
function metaParts(day: string | null, account: string, category: string | null | undefined): { key: string; node: ReactNode }[] {
  return [
    ...(day === null ? [] : [{ key: 'day', node: day }]),
    { key: 'account', node: account },
    ...(category === undefined
      ? []
      : [{ key: 'category', node: category === null ? <span className="text-warning-foreground">No category</span> : category }]),
  ];
}

interface EntryRowProps {
  readonly entry: Entry;
  readonly names: ReadonlyMap<string, string>;
}

function EntryRow({ entry, names }: EntryRowProps) {
  const titleId = useId();
  const locale = useLocale();
  const signed = useShownChange();
  const today = todayInBerlin();
  const day = dayOf(entry);
  const rises = BigInt(entry.amountMinor) > 0n;
  const amount = signed(entry.amountMinor, entry.currency);
  // Pending entries cannot carry a category, so their line names none.
  const category = entry.kind === 'booked' ? (entry.categoryId === null ? null : (names.get(entry.categoryId) ?? null)) : undefined;

  return (
    <li aria-labelledby={titleId}>
      <Item size="sm">
        <ItemContent>
          <div className="flex min-w-0 items-center gap-2">
            <ItemTitle id={titleId} className="min-w-0">
              {entry.description ?? 'No description'}
            </ItemTitle>
            {entry.kind === 'pending' ? (
              <Badge variant="outline" className="shrink-0">
                Pending
              </Badge>
            ) : null}
          </div>
          <ItemDescription>
            {/* The line wraps only between parts, and a no-break space keeps each dot with the part before it. */}
            {metaParts(day === null ? null : formatDay(day, locale, today), entry.account.displayName, category).map(
              ({ key, node }, index) => (
                <Fragment key={key}>
                  {index === 0 ? null : '\u00a0· '}
                  <span className="whitespace-nowrap">{node}</span>
                </Fragment>
              ),
            )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          {/* The tone keeps the direction while amounts are hidden, as on the other cards. */}
          <span className={cn('font-medium tabular-nums', rises && 'text-positive')}>{amount}</span>
        </ItemActions>
      </Item>
    </li>
  );
}

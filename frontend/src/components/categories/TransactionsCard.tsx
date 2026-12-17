import { CircleCheckIcon, ClockIcon, ReceiptTextIcon, SearchXIcon } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type TransactionFilter, type TransactionSort, useCategories, useTransactionsPage } from '@/lib/category-reads';
import type { Overview } from '@/lib/dashboard-reads';
import { useLocale } from '@/lib/locale';
import { useMe } from '@/lib/session';
import { type Coverage, coverage } from '@/lib/spending-coverage';
import { rangeText } from '@/lib/spending-labels';
import type { PeriodRange } from '@/lib/spending-periods';
import { type AccountGroup, AccountSwitcher, accountGroups } from './AccountSwitcher';
import { EmptyBlock, NoOwnAccounts, NotSyncedYet } from './CategoryEmpty';
import { CoverageNote } from './CoverageNote';
import { TransactionFilters } from './TransactionFilters';
import { pageCount, TransactionsPager } from './TransactionsPager';
import { TransactionsTable } from './TransactionsTable';

// The Categories page's transactions card: the bookings and pending entries of
// the page's period, for all accounts or one, filtered, searched, sorted by
// date and paged. The account, the filter, the search and the sort reset per
// visit (ruling 5); a change to any of them, or to the period, starts again on
// page 1 and clears the selection. Pages hold 25 rows, 40 with compact tables
// (ruling 7).

const pageSize = 25;
const compactPageSize = 40;

interface TransactionsCardProps {
  /** The overview the page already read: the accounts to choose from and their sync coverage. */
  readonly overview: Overview;
  /** The page's period, the one the charts show. */
  readonly range: PeriodRange;
  readonly today: string;
}

export function TransactionsCard({ overview, range, today }: TransactionsCardProps) {
  const groups = accountGroups(overview);
  if (groups.length === 0) {
    return (
      <CardFrame>
        <CardContent>
          <NoOwnAccounts />
        </CardContent>
      </CardFrame>
    );
  }
  return <Transactions groups={groups} range={range} today={today} />;
}

interface CardFrameProps {
  readonly action?: ReactNode;
  readonly children: ReactNode;
}

function CardFrame({ action, children }: CardFrameProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <Card>
        {/* The tools sit in one padded column, so the table can run to the card's edges. */}
        <div className="flex flex-col gap-4 px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id={headingId} className="text-base leading-snug font-semibold">
              Transactions
            </h2>
            {action}
          </div>
        </div>
        {children}
      </Card>
    </section>
  );
}

/** A value kept for one scope: it falls back to `initial` as soon as the scope changes. */
function useScoped<T>(scope: string, initial: T): [T, (value: T) => void] {
  const [held, setHeld] = useState<{ readonly scope: string; readonly value: T }>({ scope, value: initial });
  return [held.scope === scope ? held.value : initial, (value) => setHeld({ scope, value })];
}

interface TransactionsProps {
  readonly groups: readonly AccountGroup[];
  readonly range: PeriodRange;
  readonly today: string;
}

function Transactions({ groups, range, today }: TransactionsProps) {
  const locale = useLocale();
  const compact = useMe().data?.preferences.compactTables ?? false;
  const size = compact ? compactPageSize : pageSize;
  const accounts = groups.flatMap((group) => group.accounts);
  const [chosen, setChosen] = useState<string | null>(null);
  const account = accounts.find(({ id }) => id === chosen) ?? null;
  const [filter, setFilter] = useState<TransactionFilter>('all');
  const [sort, setSort] = useState<TransactionSort>('newest');
  const [search, setSearch] = useState('');
  const scope = JSON.stringify([range.from, range.to, account?.id ?? null, filter, search.trim(), sort, size]);
  const [page, setPage] = useScoped(scope, 1);
  const [selected, setSelected] = useScoped<ReadonlySet<string>>(`${scope}/${page}`, new Set());

  const transactions = useTransactionsPage({
    from: range.from,
    to: range.to,
    accounts: account === null ? null : [account.id],
    search,
    filter,
    sort,
    page,
    limit: size,
  });
  const categories = useCategories();
  const answer = transactions.data;
  const total = answer?.counts[filter];
  const fresh = answer !== undefined && !transactions.isPlaceholderData;

  // A page past the end, after bookings left the filter (an assignment, a sync), moves to the last page.
  const lastPage = total === undefined ? 1 : pageCount(total, size);
  useEffect(() => {
    if (fresh && page > lastPage) setPage(lastPage);
  }, [fresh, page, lastPage, setPage]);

  const covered = coverage(account === null ? accounts : [account], range, today);
  const period = rangeText(range.from, range.labelTo, locale, today);

  return (
    <CardFrame action={<AccountSwitcher groups={groups} value={account?.id ?? null} onChange={setChosen} />}>
      <div className="flex flex-col gap-3 px-5">
        <TransactionFilters search={search} onSearch={setSearch} filter={filter} onFilter={setFilter} counts={answer?.counts} />
        <CoverageNote coverage={covered} today={today} subject="rows" />
      </div>
      {answer !== undefined && categories.data !== undefined ? (
        answer.transactions.length === 0 ? (
          total !== undefined && total > 0 ? (
            <Loading />
          ) : (
            <CardContent>
              <NoEntries filter={filter} search={search.trim()} period={period} coverage={covered} range={range} today={today} />
            </CardContent>
          )
        ) : (
          <>
            <TransactionsTable
              entries={answer.transactions}
              categories={categories.data.categories}
              caption={`Transactions of ${account?.displayName ?? 'all accounts'}, ${period}, ${sort === 'newest' ? 'newest first' : 'oldest first'}`}
              sort={sort}
              onSort={setSort}
              showAccount={account === null}
              selected={selected}
              onSelect={setSelected}
              compact={compact}
              today={today}
              stale={transactions.isPlaceholderData}
            />
            <CardFooter>
              <TransactionsPager page={page} size={size} total={total ?? 0} shown={answer.transactions.length} onPage={setPage} />
            </CardFooter>
          </>
        )
      ) : transactions.isError || categories.isError ? (
        <CardContent>
          <ErrorAlert
            title="Transactions could not be loaded"
            message={messageFor(reasonOf(transactions.error ?? categories.error))}
            onRetry={() => {
              if (transactions.isError) void transactions.refetch();
              if (categories.isError) void categories.refetch();
            }}
          />
        </CardContent>
      ) : (
        <Loading />
      )}
    </CardFrame>
  );
}

function Loading() {
  return (
    <CardContent>
      <div role="status" aria-busy="true" aria-label="Transactions, loading" className="flex flex-col gap-3">
        {['a', 'b', 'c', 'd', 'e'].map((key) => (
          <Skeleton key={key} className="h-10 w-full" />
        ))}
      </div>
    </CardContent>
  );
}

interface NoEntriesProps {
  readonly filter: TransactionFilter;
  /** The trimmed search text; empty for none. */
  readonly search: string;
  /** The period as the charts name it: "1 to 18 November". */
  readonly period: string;
  /** The sync coverage of the period for the chosen accounts. */
  readonly coverage: Coverage;
  readonly range: PeriodRange;
  readonly today: string;
}

/**
 * Why the table is empty: the search, or the filter that left nothing. An empty period that is not
 * fully synced is not confirmed empty, so it says what is not synced yet.
 */
function NoEntries({ filter, search, period, coverage: covered, range, today }: NoEntriesProps) {
  if (search !== '')
    return <EmptyBlock icon={<SearchXIcon aria-hidden="true" strokeWidth={1.75} />} title={`No bookings match “${search}”`} />;
  switch (filter) {
    case 'uncategorized':
      return <EmptyBlock icon={<CircleCheckIcon aria-hidden="true" strokeWidth={1.75} />} title="Every booking has a category" />;
    case 'pending':
      return <EmptyBlock icon={<ClockIcon aria-hidden="true" strokeWidth={1.75} />} title="No pending entries" />;
    case 'all':
      if (covered.state === 'partial') return <NotSyncedYet coverage={covered} range={range} today={today} subject="rows" />;
      return <EmptyBlock icon={<ReceiptTextIcon aria-hidden="true" strokeWidth={1.75} />} title={`No bookings from ${period}`} />;
  }
}

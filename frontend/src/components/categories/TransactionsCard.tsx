import { CircleCheckIcon, ClockIcon, ReceiptTextIcon, SearchXIcon, TagsIcon } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { SelectionGoalActions } from '@/components/goals/SelectionGoalActions';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { CardContent, CardFooter } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useArrival } from '@/hooks/use-arrival';
import { useOpenTransaction } from '@/hooks/use-open-transaction';
import { useRowFocus } from '@/hooks/use-row-focus';
import { reasonOf } from '@/lib/api-errors';
import { assignedRow, useCategoryAssignment } from '@/lib/assignment-undo';
import { messageFor } from '@/lib/auth-messages';
import { atStep, transactionPageSizes } from '@/lib/card-layout/card-steps';
import {
  automaticSource,
  type BookedEntry,
  type Category,
  type TransactionFilter,
  type TransactionSort,
  useCategories,
  useTransactionsPage,
} from '@/lib/category-reads';
import type { Overview } from '@/lib/dashboard-reads';
import { useGoalTagging } from '@/lib/goal-tagging';
import { useLocale } from '@/lib/locale';
import { useMe } from '@/lib/session';
import { type Coverage, coverage } from '@/lib/spending-coverage';
import { rangeText } from '@/lib/spending-labels';
import { type PeriodChoice, type PeriodRange, periodRange } from '@/lib/spending-periods';
import { entryKey } from '@/lib/transaction-entry';
import { type AccountGroup, AccountSwitcher, accountGroups } from './AccountSwitcher';
import { BulkActionBar } from './BulkActionBar';
import { EmptyBlock, NoOwnAccounts, NotSyncedYet } from './CategoryEmpty';
import { CoverageNote } from './CoverageNote';
import { PeriodSelect } from './PeriodSelect';
import { TransactionDialog } from './TransactionDialog';
import { TransactionFilters } from './TransactionFilters';
import { pageCount, TransactionsPager } from './TransactionsPager';
import { TransactionsTable } from './TransactionsTable';

// The Categories page's transactions card: the bookings and pending entries of
// the page's period, for all accounts or one, filtered, searched, sorted by
// date and paged. The account, the filter, the search and the sort reset per
// visit (ruling 5); a change to any of them, or to the period, starts again on
// page 1 and clears the selection. Pages hold 25 rows, 40 with compact tables
// (ruling 7); the size step makes that 10 or 50, and a set height 50. Without
// the spending charts on the page, the card shows the page's period select itself.
// A row opens its details, where its category and goal can be set too.

interface TransactionsCardProps {
  /** The overview the page already read: the accounts to choose from and their sync coverage. */
  readonly overview: Overview;
  /** The page's period, the one the charts show. */
  readonly period: PeriodChoice;
  /** Set when the page shows no spending charts: the card then shows the period select, which changes the page's period. */
  readonly onPeriodChange: ((period: PeriodChoice) => void) | null;
  readonly today: string;
  /** The card's size step: the page size. */
  readonly step: number;
  /** The page was opened to sort bookings: the table starts with those without a category, and its heading takes the focus. */
  readonly sorting: boolean;
  /** The table has started that way, which it does once per visit: a table shown again later starts with every entry. */
  readonly onSortingStarted: () => void;
}

export function TransactionsCard({ overview, period, onPeriodChange, today, step, sorting, onSortingStarted }: TransactionsCardProps) {
  const groups = accountGroups(overview);
  const periodSelect = onPeriodChange === null ? null : <PeriodSelect choice={period} today={today} onChange={onPeriodChange} />;
  if (groups.length === 0) {
    return (
      <CardFrame action={periodSelect}>
        <CardContent>
          <NoOwnAccounts />
        </CardContent>
      </CardFrame>
    );
  }
  return (
    <Transactions
      groups={groups}
      range={periodRange(period, today)}
      today={today}
      sizes={atStep(transactionPageSizes, step)}
      periodSelect={periodSelect}
      sorting={sorting}
      onSortingStarted={onSortingStarted}
    />
  );
}

interface CardFrameProps {
  readonly action?: ReactNode;
  /** The heading, focused when the control that had the focus goes away (the bulk bar). */
  readonly headingRef?: RefObject<HTMLHeadingElement | null>;
  readonly children: ReactNode;
}

function CardFrame({ action, headingRef, children }: CardFrameProps) {
  const headingId = useId();
  return (
    <GridCard
      labelledBy={headingId}
      header={
        // The tools sit in one padded column, so the table can run to the card's edges.
        <div className="flex flex-col gap-4 px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* The scroll margin keeps the card's top edge below the page header. */}
            <h2 id={headingId} ref={headingRef} tabIndex={-1} className="scroll-mt-24 text-base leading-snug font-semibold outline-none">
              Transactions
            </h2>
            {action}
          </div>
        </div>
      }
    >
      {children}
    </GridCard>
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
  /** Rows per page with roomy and with compact tables. */
  readonly sizes: { readonly roomy: number; readonly compact: number };
  /** The period select beside the account switcher; `null` while the charts show it. */
  readonly periodSelect: ReactNode;
  readonly sorting: boolean;
  readonly onSortingStarted: () => void;
}

function Transactions({ groups, range, today, sizes, periodSelect, sorting, onSortingStarted }: TransactionsProps) {
  const locale = useLocale();
  const compact = useMe().data?.preferences.compactTables ?? false;
  const size = compact ? sizes.compact : sizes.roomy;
  const accounts = groups.flatMap((group) => group.accounts);
  const [chosen, setChosen] = useState<string | null>(null);
  const account = accounts.find(({ id }) => id === chosen) ?? null;
  const [filter, setFilter] = useState<TransactionFilter>(sorting ? 'uncategorized' : 'all');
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
  const details = useOpenTransaction(transactions.data?.transactions);
  // The table waits for the goals, so its goal column never comes in late.
  const tagging = useGoalTagging(details.onTagged);
  const heading = useRef<HTMLHeadingElement>(null);
  // The page ends the visit as soon as the table has started, while the heading stays in view until the user acts.
  const [arriving] = useState(sorting);
  useArrival(heading, arriving);
  useEffect(() => {
    if (sorting) onSortingStarted();
  }, [sorting, onSortingStarted]);
  const answer = transactions.data;
  const total = answer?.counts[filter];
  const fresh = answer !== undefined && !transactions.isPlaceholderData;

  // A page past the end, after bookings left the filter (an assignment, a sync), moves to the last page.
  const lastPage = total === undefined ? 1 : pageCount(total, size);
  useEffect(() => {
    if (fresh && page > lastPage) setPage(lastPage);
  }, [fresh, page, lastPage, setPage]);

  const covered = coverage(account === null ? accounts : [account], range, today);
  const listed = answer !== undefined && categories.data !== undefined && tagging !== undefined;
  // An empty list waiting for its page (a page past the end) shows the skeleton.
  const awaiting = total !== undefined && total > 0;
  const booked = (answer?.transactions ?? []).filter((entry) => entry.kind === 'booked');
  // A page past the end shows no rows until the last page is read, so the focus waits.
  const rowless = !listed || (answer.transactions.length === 0 && awaiting);
  const rowFocus = useRowFocus(heading, rowless ? undefined : booked.map(({ id }) => id));
  // The dialog keeps the focus among its own controls, apart from the rows behind it.
  const detailsTitle = useRef<HTMLHeadingElement>(null);
  const opened = details.entry;
  const detailsFocus = useRowFocus(detailsTitle, opened?.kind === 'booked' ? [opened.id] : []);
  const detailsOpen = useRef(false);
  // Where the opened booking stands among the listed ones, or stood last.
  const place = useRef(0);
  useEffect(() => {
    detailsOpen.current = details.open;
    const index = opened === null ? -1 : booked.findIndex(({ id }) => id === entryKey(opened));
    if (index !== -1) place.current = index;
  });
  const assignment = useCategoryAssignment(
    categories.data?.categories ?? [],
    (bookings) => (detailsOpen.current ? detailsFocus : rowFocus).focusFirst(bookings),
    details.onAssigned,
  );
  // The not synced empty state names the synced days itself; the warning line sits only above rows or a filter's own empty text.
  const notSyncedEmpty = filter === 'all' && search.trim() === '' && covered.state === 'partial';
  const warns = listed && (answer.transactions.length > 0 || (!awaiting && !notSyncedEmpty));

  // The ticked booked rows of this page, as they were before any assignment.
  const ticked = booked.filter(({ id }) => selected.has(id));
  const tickedRows = ticked.map(assignedRow);
  const automatic = tickedRows.filter(({ source }) => automaticSource(source) !== undefined);
  const clearSelection = () => {
    setSelected(new Set());
    heading.current?.focus();
  };
  /** The writes on one booking. Each can take its control away, and in the table with a filter the row too. */
  const writesFrom = ({ follow }: typeof rowFocus) => {
    const onConfirm = (entry: BookedEntry) => follow(entry.id, assignment.confirm([assignedRow(entry)]));
    return {
      onConfirm,
      onPick: (entry: BookedEntry, category: Category | null) => {
        if ((category?.id ?? null) !== entry.categoryId) follow(entry.id, assignment.move([assignedRow(entry)], category));
        // Choosing the category that an automatic row already has confirms it (ruling 19).
        else if (automaticSource(entry.categorySource) !== undefined) onConfirm(entry);
      },
      onCreate: (entry: BookedEntry, name: string) => follow(entry.id, assignment.create([assignedRow(entry)], name)),
    };
  };
  /** After the dialog has closed: the description that opened it, else the row that took its place. */
  const leaveDetails = () => {
    if (opened === null) return;
    const key = entryKey(opened);
    const opener = heading.current?.closest('section')?.querySelector<HTMLElement>(`[data-details="${CSS.escape(key)}"]`);
    if (opener) opener.focus();
    else rowFocus.focusAround(key, place.current);
  };
  // A bulk assignment that went through clears the selection; the bar goes, so the focus moves to the heading.
  const afterBulk = (outcome: { readonly failed: number } | null) => {
    if (outcome !== null && outcome.failed === 0) clearSelection();
  };
  const period = rangeText(range.from, range.labelTo, locale, today);
  const switcher = <AccountSwitcher groups={groups} value={account?.id ?? null} onChange={setChosen} />;

  return (
    <CardFrame
      headingRef={heading}
      action={
        periodSelect === null ? (
          switcher
        ) : (
          <div className="flex max-w-full flex-wrap items-center gap-3">
            {periodSelect}
            {switcher}
          </div>
        )
      }
    >
      <div className="flex flex-col gap-3 px-5">
        <TransactionFilters search={search} onSearch={setSearch} filter={filter} onFilter={setFilter} counts={answer?.counts} />
        {warns ? <CoverageNote coverage={covered} today={today} subject="rows" /> : null}
        {ticked.length === 0 || categories.data === undefined ? null : (
          <BulkActionBar
            count={ticked.length}
            categories={categories.data.categories}
            busy={assignment.busy}
            onPick={(category) => void assignment.move(tickedRows, category).then(afterBulk)}
            onCreate={(name) => void assignment.create(tickedRows, name).then(afterBulk)}
            onConfirm={automatic.length === 0 ? null : () => void assignment.confirm(automatic).then(afterBulk)}
            onClear={clearSelection}
          >
            {tagging ? <SelectionGoalActions tagging={tagging} bookings={ticked} onDone={clearSelection} /> : null}
          </BulkActionBar>
        )}
      </div>
      {listed ? (
        answer.transactions.length === 0 ? (
          awaiting ? (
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
              {...writesFrom(rowFocus)}
              onOpen={details.show}
              saving={assignment.saving}
              tagging={tagging}
              onFocusRow={(booking) => rowFocus.focusFirst([booking])}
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
      {opened === null ? null : (
        <TransactionDialog
          entry={opened}
          open={details.open}
          onOpenChange={details.setOpen}
          categories={categories.data?.categories ?? []}
          today={today}
          busy={assignment.saving(entryKey(opened))}
          {...writesFrom(detailsFocus)}
          tagging={tagging ?? null}
          onGoalGone={() => detailsFocus.focusFirst([entryKey(opened)])}
          title={detailsTitle}
          onClosed={leaveDetails}
        />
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
    case 'automatic':
      return <EmptyBlock icon={<TagsIcon aria-hidden="true" strokeWidth={1.75} />} title="No automatic categories" />;
    case 'pending':
      return <EmptyBlock icon={<ClockIcon aria-hidden="true" strokeWidth={1.75} />} title="No pending entries" />;
    case 'all':
      if (covered.state === 'partial') return <NotSyncedYet coverage={covered} range={range} today={today} subject="rows" />;
      return <EmptyBlock icon={<ReceiptTextIcon aria-hidden="true" strokeWidth={1.75} />} title={`No bookings from ${period}`} />;
  }
}

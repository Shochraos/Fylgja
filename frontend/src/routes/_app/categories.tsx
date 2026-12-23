import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { CategoriesPanel } from '@/components/categories/CategoriesPanel';
import { SpendingCharts } from '@/components/categories/SpendingCharts';
import { TransactionsCard } from '@/components/categories/TransactionsCard';
import { FirstRun } from '@/components/dashboard/FirstRun';
import { CardGrid } from '@/components/layout/CardGrid';
import { AddBankDialog } from '@/components/settings/banks/AddBankDialog';
import { ChooseAccountsDialog } from '@/components/settings/banks/ChooseAccountsDialog';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { SectionSkeleton } from '@/components/states/SectionSkeleton';
import { useChooseAccounts } from '@/hooks/use-choose-accounts';
import { useRefreshAfterRuns } from '@/hooks/use-refresh-after-runs';
import { useSortingRun } from '@/hooks/use-sorting-run';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type LayoutEditor, useLayoutEditor } from '@/lib/card-layout/use-layout-editor';
import { type Overview, overviewQueryKey, useOverview } from '@/lib/dashboard-reads';
import { isFirstRun } from '@/lib/first-run';
import { ownsBankAccount } from '@/lib/owned-bank-accounts';
import type { PeriodChoice } from '@/lib/spending-periods';
import { type CardLayout, type CategoriesViewOptions, useViewOptions } from '@/lib/view-options';

// Spending by category and the transactions to sort (#45). Like the dashboard,
// a user who sees no item at all gets the first run instead of the cards
// (ruling 19); the cards themselves handle a user without a bank account of
// their own. Both cards read one period, chosen on the charts and reset per
// visit (ruling 5). `/categories?filter=uncategorized` opens the page to sort
// this month's bookings without a category: the table starts with that filter,
// and the parameter leaves the URL, so a reload does not start it again.
export const Route = createFileRoute('/_app/categories')({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { filter?: 'uncategorized' } =>
    search.filter === 'uncategorized' ? { filter: search.filter } : {},
  head: () => ({ meta: [{ title: 'Categories · Fylgja' }] }),
  staticData: { title: 'Categories', panel: { page: 'categories', Content: CategoriesPanel } },
  component: Categories,
});

interface SortingVisits {
  /** How many visits asked for the bookings to sort since the page opened; each one starts the transactions table over. */
  readonly count: number;
  /** The table has not started for the last of them yet. */
  readonly waiting: boolean;
  /** Ends the last visit: the table has started for it. */
  readonly onStarted: () => void;
}

/** The visits through `?filter=uncategorized`; `onVisit` runs for each one after the first. */
function useSortingVisits(onVisit: () => void): SortingVisits {
  // The router hands a value that `validateSearch` left out through to here all the same.
  const asked = Route.useSearch().filter === 'uncategorized';
  const navigate = useNavigate();
  const [seen, setSeen] = useState(asked);
  const [count, setCount] = useState(asked ? 1 : 0);
  const [started, setStarted] = useState(0);
  if (asked !== seen) {
    setSeen(asked);
    if (asked) {
      setCount(count + 1);
      onVisit();
    }
  }
  useEffect(() => {
    if (asked) void navigate({ to: '/categories', search: {}, replace: true, resetScroll: false });
  }, [asked, navigate]);
  return { count, waiting: count > started, onStarted: () => setStarted(count) };
}

function Categories() {
  useRefreshAfterRuns();
  const queryClient = useQueryClient();
  const view = useViewOptions('categories');
  const editor = useLayoutEditor('categories');
  // The overview's accounts and their coverage do not depend on the counted buckets; these are the dashboard's defaults.
  const overview = useOverview({ investments: true, liabilities: true });
  useSortingRun(overview.data !== undefined && ownsBankAccount(overview.data));
  // The dialogs live above the first-run switch, so Choose accounts stays open when the new login ends the first run.
  const choice = useChooseAccounts();
  const [adding, setAdding] = useState(false);
  // The login Add bank created: while the page is still in its first run, a failed listing start of it shows here.
  const [added, setAdded] = useState<string | null>(null);
  const addedFailure = added === null ? undefined : choice.failureOf(added);
  const failure = overview.isError ? overview.error : view.isError ? view.error : null;
  const today = todayInBerlin();
  const thisMonth: PeriodChoice = { kind: 'month', month: today.slice(0, 7) };
  const [period, setPeriod] = useState<PeriodChoice>(thisMonth);
  const sortingVisits = useSortingVisits(() => setPeriod(thisMonth));

  return (
    <div className="grid gap-6 @xl/main:gap-8">
      {failure !== null ? (
        <ErrorAlert
          title="Spending could not be loaded"
          message={messageFor(reasonOf(failure))}
          onRetry={() => {
            if (overview.isError) void overview.refetch();
            if (view.isError) view.retry();
          }}
        />
      ) : overview.data === undefined || view.options === undefined || view.layout === undefined ? (
        <SectionSkeleton label="Where the money went" />
      ) : isFirstRun(overview.data) ? (
        <>
          {addedFailure === undefined ? null : <FailureAlert message={addedFailure} />}
          <FirstRun onAddBank={() => setAdding(true)} />
        </>
      ) : (
        <CategoriesCards
          overview={overview.data}
          options={view.options}
          layout={view.layout}
          editor={editor}
          period={period}
          onPeriodChange={setPeriod}
          today={today}
          sortingVisits={sortingVisits}
        />
      )}
      <AddBankDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(login) => {
          // The new login is a bank group: the page leaves its first run.
          void queryClient.invalidateQueries({ queryKey: overviewQueryKey });
          setAdded(login.id);
          choice.chooseAccounts(login.id);
        }}
      />
      <ChooseAccountsDialog {...choice.dialog} />
    </div>
  );
}

interface CategoriesCardsProps {
  readonly overview: Overview;
  readonly options: CategoriesViewOptions;
  readonly layout: CardLayout;
  readonly editor: LayoutEditor;
  /** The period both cards read, kept on the page. */
  readonly period: PeriodChoice;
  readonly onPeriodChange: (period: PeriodChoice) => void;
  readonly today: string;
  readonly sortingVisits: SortingVisits;
}

/** The page's cards on the card grid. */
function CategoriesCards({ overview, options, layout, editor, period, onPeriodChange, today, sortingVisits }: CategoriesCardsProps) {
  // Without the charts, which hold the period select, the transactions card shows it; while editing, the draft decides.
  const charted = (editor.draft ?? layout).cards.some((card) => card.type === 'spendingCharts');
  return (
    <CardGrid
      page="categories"
      layout={layout}
      editor={editor}
      render={(card) => {
        switch (card.type) {
          case 'spendingCharts':
            return (
              <SpendingCharts
                overview={overview}
                options={options}
                choice={period}
                onChoiceChange={onPeriodChange}
                today={today}
                step={card.step}
              />
            );
          case 'transactions':
            return (
              <TransactionsCard
                key={sortingVisits.count}
                overview={overview}
                period={period}
                onPeriodChange={charted ? null : onPeriodChange}
                today={today}
                step={card.step}
                sorting={sortingVisits.waiting}
                onSortingStarted={sortingVisits.onStarted}
              />
            );
          default:
            return null;
        }
      }}
    />
  );
}

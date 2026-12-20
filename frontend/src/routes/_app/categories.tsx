import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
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
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type LayoutEditor, useLayoutEditor } from '@/lib/card-layout/use-layout-editor';
import { type Overview, overviewQueryKey, useOverview } from '@/lib/dashboard-reads';
import { isFirstRun } from '@/lib/first-run';
import type { PeriodChoice } from '@/lib/spending-periods';
import { type CardLayout, type CategoriesViewOptions, useViewOptions } from '@/lib/view-options';

// Spending by category and the transactions to sort (#45). Like the dashboard,
// a user who sees no item at all gets the first run instead of the cards
// (ruling 19); the cards themselves handle a user without a bank account of
// their own. Both cards read one period, chosen on the charts and reset per
// visit (ruling 5).
export const Route = createFileRoute('/_app/categories')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Categories · Fylgja' }] }),
  staticData: { title: 'Categories', panel: { page: 'categories', Content: CategoriesPanel } },
  component: Categories,
});

function Categories() {
  useRefreshAfterRuns();
  const queryClient = useQueryClient();
  const view = useViewOptions('categories');
  const editor = useLayoutEditor('categories');
  // The overview's accounts and their coverage do not depend on the counted buckets; these are the dashboard's defaults.
  const overview = useOverview({ investments: true, liabilities: true });
  // The dialogs live above the first-run switch, so Choose accounts stays open when the new login ends the first run.
  const choice = useChooseAccounts();
  const [adding, setAdding] = useState(false);
  // The login Add bank created: while the page is still in its first run, a failed listing start of it shows here.
  const [added, setAdded] = useState<string | null>(null);
  const addedFailure = added === null ? undefined : choice.failureOf(added);
  const failure = overview.isError ? overview.error : view.isError ? view.error : null;
  const today = todayInBerlin();
  const [period, setPeriod] = useState<PeriodChoice>({ kind: 'month', month: today.slice(0, 7) });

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
}

/** The page's cards on the card grid. */
function CategoriesCards({ overview, options, layout, editor, period, onPeriodChange, today }: CategoriesCardsProps) {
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
                overview={overview}
                period={period}
                onPeriodChange={charted ? null : onPeriodChange}
                today={today}
                step={card.step}
              />
            );
          default:
            return null;
        }
      }}
    />
  );
}

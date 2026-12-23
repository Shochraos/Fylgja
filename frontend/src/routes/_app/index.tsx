import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { type ReactElement, useEffect, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { AccountCard } from '@/components/dashboard/AccountCard';
import { AccountsCard } from '@/components/dashboard/AccountsCard';
import { CategoryCard } from '@/components/dashboard/CategoryCard';
import { DashboardPanel } from '@/components/dashboard/DashboardPanel';
import { DashboardSkeleton } from '@/components/dashboard/DashboardSkeleton';
import { DepotCard } from '@/components/dashboard/DepotCard';
import { FirstRun } from '@/components/dashboard/FirstRun';
import { MonthSpendingCard } from '@/components/dashboard/MonthSpendingCard';
import { MonthTrendCard } from '@/components/dashboard/MonthTrendCard';
import { NetWorthCard } from '@/components/dashboard/NetWorthCard';
import { NetWorthForecastCard } from '@/components/dashboard/NetWorthForecastCard';
import { RecentTransactionsCard } from '@/components/dashboard/RecentTransactionsCard';
import { ToSortCard } from '@/components/dashboard/ToSortCard';
import { UpcomingCard } from '@/components/dashboard/UpcomingCard';
import { CardGrid } from '@/components/layout/CardGrid';
import { AddBankDialog } from '@/components/settings/banks/AddBankDialog';
import { ChooseAccountsDialog } from '@/components/settings/banks/ChooseAccountsDialog';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { type ChooseAccounts, useChooseAccounts } from '@/hooks/use-choose-accounts';
import { useForecastRun } from '@/hooks/use-forecast-run';
import { useRefreshAfterRuns } from '@/hooks/use-refresh-after-runs';
import { useSortingRun } from '@/hooks/use-sorting-run';
import { type AccountCardAccount, accountCardAccounts } from '@/lib/account-card-accounts';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { atStep, comingUpLimits } from '@/lib/card-layout/card-steps';
import { type LayoutEditor, useLayoutEditor } from '@/lib/card-layout/use-layout-editor';
import type { Category } from '@/lib/category-reads';
import { dashboardCardItems } from '@/lib/dashboard-card-items';
import { type Overview, overviewQueryKey, useCategories, useOverview } from '@/lib/dashboard-reads';
import { type DepotCardDepot, depotCardDepots } from '@/lib/depot-card-depots';
import { isFirstRun } from '@/lib/first-run';
import { forecastAccounts } from '@/lib/month-trend';
import { ownsBankAccount } from '@/lib/owned-bank-accounts';
import { type CardLayout, type DashboardViewOptions, useViewOptions } from '@/lib/view-options';
import type { LayoutCard } from '../../../../backend/src/preferences/card-layout';

// The dashboard. A failed OIDC link lands here signed in as `/?error=<reason>`:
// the alert stays while the param leaves the URL, so a reload does not show it
// again.
export const Route = createFileRoute('/_app/')({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === 'string' ? { error: search.error } : {},
  head: () => ({ meta: [{ title: 'Dashboard · Fylgja' }] }),
  staticData: { title: 'Dashboard', panel: { page: 'dashboard', Content: DashboardPanel } },
  component: Dashboard,
});

function Dashboard() {
  const { error } = Route.useSearch();
  const [shownError] = useState(error);
  const navigate = useNavigate();
  useRefreshAfterRuns();

  useEffect(() => {
    if (error !== undefined) void navigate({ to: '/', search: {}, replace: true });
  }, [error, navigate]);

  return (
    <div className="flex flex-col gap-6">
      {shownError === undefined ? null : <FailureAlert message={messageFor(shownError)} />}
      <DashboardBody />
    </div>
  );
}

/** Waits for the page's view options, which decide what the figures count. */
function DashboardBody() {
  const view = useViewOptions('dashboard');
  if (view.options !== undefined && view.layout !== undefined) return <DashboardContent options={view.options} layout={view.layout} />;
  if (view.isError) {
    return <ErrorAlert title="Dashboard could not be loaded" message={messageFor(reasonOf(view.error))} onRetry={view.retry} />;
  }
  return <DashboardSkeleton />;
}

interface DashboardContentProps {
  readonly options: DashboardViewOptions;
  /** The layout the page shows. */
  readonly layout: CardLayout;
}

/** The cards, or the first-run state while the user sees no item at all. */
function DashboardContent({ options, layout }: DashboardContentProps) {
  const queryClient = useQueryClient();
  const overview = useOverview({ investments: options.countInvestments, liabilities: options.subtractCreditCards });
  useSortingRun(overview.data !== undefined && ownsBankAccount(overview.data));
  const { trendAccounts } = options;
  useForecastRun(overview.data !== undefined && forecastAccounts(overview.data, trendAccounts) !== null, trendAccounts);
  // The dialogs live above the first-run switch, so Choose accounts stays open when the new login ends the first run.
  const choice = useChooseAccounts();
  const [adding, setAdding] = useState(false);
  // The login Add bank created: while the page is still in its first run, a failed listing start of it shows here;
  // afterwards its group in the banks card shows it.
  const [added, setAdded] = useState<string | null>(null);
  const addedFailure = added === null ? undefined : choice.failureOf(added);
  const addBank = () => setAdding(true);
  const editor = useLayoutEditor('dashboard');
  // While editing, the draft's Coming up step decides the count, so the projection keeps sharing the card's read.
  const upcomingLimit = upcomingLimitOf(editor.draft ?? layout);

  return (
    <>
      {overview.isPending ? (
        <DashboardSkeleton />
      ) : overview.isError ? (
        <ErrorAlert
          title="Dashboard could not be loaded"
          message={messageFor(reasonOf(overview.error))}
          onRetry={() => void overview.refetch()}
        />
      ) : isFirstRun(overview.data) ? (
        <>
          {addedFailure === undefined ? null : <FailureAlert message={addedFailure} />}
          <FirstRun onAddBank={addBank} />
        </>
      ) : (
        <DashboardGrid
          layout={layout}
          editor={editor}
          context={{ options, overview: overview.data, onAddBank: addBank, choice, upcomingLimit }}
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
    </>
  );
}

interface DashboardCardContext {
  readonly options: DashboardViewOptions;
  readonly overview: Overview;
  readonly onAddBank: () => void;
  readonly choice: ChooseAccounts;
  /** Coming up's entry count, which the cash balance's projection shares. */
  readonly upcomingLimit: number;
}

interface DashboardGridProps {
  readonly layout: CardLayout;
  readonly editor: LayoutEditor;
  readonly context: DashboardCardContext;
}

/** The items the bound cards show, by ID. */
interface BoundCardItems {
  readonly accounts: ReadonlyMap<string, AccountCardAccount>;
  readonly depots: ReadonlyMap<string, DepotCardDepot>;
  /** `undefined` while the categories are not read. */
  readonly categories: ReadonlyMap<string, Category> | undefined;
}

/** The dashboard's cards on the card grid, with the items its bound cards may show. */
function DashboardGrid({ layout, editor, context }: DashboardGridProps) {
  const { overview } = context;
  const ownsAccount = ownsBankAccount(overview);
  // Only a Category card needs the categories here, and it needs a bank account of the user's own.
  const categories = useCategories(ownsAccount);
  const accounts = accountCardAccounts(overview);
  const depots = depotCardDepots(overview);
  const items: BoundCardItems = {
    accounts: new Map(accounts.map((account) => [account.id, account])),
    depots: new Map(depots.map((depot) => [depot.id, depot])),
    categories: categories.data === undefined ? undefined : new Map(categories.data.categories.map((category) => [category.id, category])),
  };
  return (
    <CardGrid
      page="dashboard"
      layout={layout}
      editor={editor}
      ownsBankAccount={ownsAccount}
      items={dashboardCardItems(accounts, depots, categories.data)}
      render={(card) => dashboardCard(card, context, items)}
    />
  );
}

/**
 * Coming up's entry count at its size step, or the count of its default step without the card: the cash balance's
 * projection reads the same answer, so the page asks for it once.
 */
function upcomingLimitOf(layout: { readonly cards: readonly { readonly type: string; readonly step: number }[] }): number {
  const comingUp = layout.cards.find((card) => card.type === 'comingUp');
  return atStep(comingUpLimits, comingUp?.step ?? 1);
}

/**
 * What a dashboard card shows; the cards on the user's own bookings show nothing to a user without a bank account of
 * their own, and a bound card nothing once its item is not among `items`, so the next Done leaves it out.
 */
function dashboardCard(
  card: LayoutCard,
  { options, overview, onAddBank, choice, upcomingLimit }: DashboardCardContext,
  items: BoundCardItems,
): ReactElement | null {
  switch (card.type) {
    case 'cashBalance':
      return <MonthTrendCard options={options} overview={overview} step={card.step} upcomingLimit={upcomingLimit} />;
    case 'netWorth':
      return <NetWorthCard options={options} overview={overview} step={card.step} />;
    case 'banks':
      return <AccountsCard overview={overview} onAddBank={onAddBank} choice={choice} step={card.step} />;
    case 'comingUp':
      return ownsBankAccount(overview) ? (
        <UpcomingCard overview={overview} trendAccounts={options.trendAccounts} limit={upcomingLimit} />
      ) : null;
    case 'recentTransactions':
      return ownsBankAccount(overview) ? <RecentTransactionsCard overview={overview} step={card.step} /> : null;
    case 'account': {
      const account = items.accounts.get(card.account ?? '');
      return account === undefined ? null : <AccountCard account={account} step={card.step} />;
    }
    case 'depot': {
      const depot = items.depots.get(card.depot ?? '');
      return depot === undefined ? null : <DepotCard depot={depot} step={card.step} />;
    }
    case 'category': {
      // Until the categories are read, the card stays and shows how their read goes, so an edit does not drop it.
      const category = items.categories?.get(card.category ?? '');
      const gone = items.categories !== undefined && category === undefined;
      return gone || !ownsBankAccount(overview) ? null : <CategoryCard category={category} overview={overview} step={card.step} />;
    }
    case 'toSort':
      return ownsBankAccount(overview) ? <ToSortCard overview={overview} step={card.step} /> : null;
    case 'monthSpending':
      return ownsBankAccount(overview) ? <MonthSpendingCard overview={overview} step={card.step} /> : null;
    case 'netWorthForecast':
      return ownsBankAccount(overview) ? <NetWorthForecastCard options={options} overview={overview} step={card.step} /> : null;
    default:
      return null;
  }
}

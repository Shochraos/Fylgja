import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { DashboardGrid, DashboardGridSkeleton } from '@/components/dashboard/DashboardGrid';
import { FirstRun } from '@/components/dashboard/FirstRun';
import { MonthTrendCard } from '@/components/dashboard/MonthTrendCard';
import { NetWorthCard } from '@/components/dashboard/NetWorthCard';
import { AddBankDialog } from '@/components/settings/banks/AddBankDialog';
import { ChooseAccountsDialog } from '@/components/settings/banks/ChooseAccountsDialog';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { useRefreshAfterRuns } from '@/hooks/use-refresh-after-runs';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useStartListing } from '@/lib/bank-login-actions';
import { useBankLogins } from '@/lib/bank-logins';
import { overviewQueryKey, useOverview } from '@/lib/dashboard-reads';
import { isFirstRun } from '@/lib/first-run';
import { type DashboardViewOptions, useViewOptions } from '@/lib/view-options';

// The dashboard. A failed OIDC link lands here signed in as `/?error=<reason>`:
// the alert stays while the param leaves the URL, so a reload does not show it
// again.
export const Route = createFileRoute('/_app/')({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === 'string' ? { error: search.error } : {},
  head: () => ({ meta: [{ title: 'Dashboard · Finance Tracker' }] }),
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
  if (view.options !== undefined) return <DashboardContent options={view.options} />;
  if (view.isError) return <ErrorAlert title="Dashboard could not be loaded" message={messageFor('unknown')} onRetry={view.retry} />;
  return <DashboardGridSkeleton />;
}

/** The cards, or the first-run state while the user sees no item at all. */
function DashboardContent({ options }: { readonly options: DashboardViewOptions }) {
  const queryClient = useQueryClient();
  const overview = useOverview({ investments: options.countInvestments, liabilities: options.subtractCreditCards });
  const logins = useBankLogins();
  const listing = useStartListing();
  const [adding, setAdding] = useState(false);
  const [choosingFor, setChoosingFor] = useState<string | null>(null);

  // Task 6: replace this wiring with `useChooseAccounts` (hooks/use-choose-accounts.ts), as on the Banks and sync tab.
  // The dialogs live above the first-run switch, so Choose accounts stays open when the new login ends the first run.
  const chooseAccounts = (loginId: string) => listing.mutate(loginId, { onSuccess: () => setChoosingFor(loginId) });
  const choosing = logins.data?.find(({ id }) => id === choosingFor);

  return (
    <>
      {listing.isError ? <FailureAlert message={messageFor(reasonOf(listing.error))} /> : null}
      {overview.isPending ? (
        <DashboardGridSkeleton />
      ) : overview.isError ? (
        <ErrorAlert
          title="Dashboard could not be loaded"
          message={messageFor(reasonOf(overview.error))}
          onRetry={() => void overview.refetch()}
        />
      ) : isFirstRun(overview.data) ? (
        <FirstRun onAddBank={() => setAdding(true)} />
      ) : (
        <DashboardGrid
          trend={<MonthTrendCard options={options} overview={overview.data} />}
          netWorth={<NetWorthCard options={options} overview={overview.data} />}
        />
      )}
      <AddBankDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(login) => {
          // The new login is a bank group: the page leaves its first run.
          void queryClient.invalidateQueries({ queryKey: overviewQueryKey });
          chooseAccounts(login.id);
        }}
      />
      <ChooseAccountsDialog
        login={choosing}
        open={choosing !== undefined}
        onOpenChange={(open) => {
          if (!open) setChoosingFor(null);
        }}
      />
    </>
  );
}

function DashboardPanel() {
  return (
    <>
      <PagePanelSection title="Trend">
        <p className="text-sm text-muted-foreground">Accounts in the trend and what the chart compares will be set here.</p>
      </PagePanelSection>
      <PagePanelSection title="Net worth">
        <p className="text-sm text-muted-foreground">What counts towards net worth and how far back its history goes.</p>
      </PagePanelSection>
      <PagePanelSection title="Sections">
        <p className="text-sm text-muted-foreground">Which dashboard sections to show.</p>
      </PagePanelSection>
    </>
  );
}

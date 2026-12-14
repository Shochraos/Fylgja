import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { LayoutDashboardIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { PlaceholderCard } from '@/components/states/PlaceholderCard';
import { messageFor } from '@/lib/auth-messages';

// The dashboard (#44 builds its content). A failed OIDC link lands here signed
// in as `/?error=<reason>`: the alert stays while the param leaves the URL, so a
// reload does not show it again.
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

  useEffect(() => {
    if (error !== undefined) void navigate({ to: '/', search: {}, replace: true });
  }, [error, navigate]);

  return (
    <div className="flex flex-col gap-6">
      {shownError === undefined ? null : <FailureAlert message={messageFor(shownError)} />}
      <div className="grid gap-6 @xl/main:gap-8">
        <PlaceholderCard
          heading="Overview"
          description="Your money at a glance."
          icon={LayoutDashboardIcon}
          emptyTitle="The dashboard is not built yet"
          emptyDescription="The month trend, net worth, banks and accounts, coming payments and recent transactions will show here."
        />
      </div>
    </div>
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

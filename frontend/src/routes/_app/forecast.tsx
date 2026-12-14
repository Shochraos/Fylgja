import { createFileRoute } from '@tanstack/react-router';
import { CalendarRangeIcon } from 'lucide-react';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { PlaceholderCard } from '@/components/states/PlaceholderCard';

// Projected balances and planned events (#46 builds its content).
export const Route = createFileRoute('/_app/forecast')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Forecast · Finance Tracker' }] }),
  staticData: { title: 'Forecast', panel: { page: 'forecast', Content: ForecastPanel } },
  component: Forecast,
});

function Forecast() {
  return (
    <div className="grid gap-6 @xl/main:gap-8">
      <PlaceholderCard
        heading="Outlook"
        description="Where your balances are heading."
        icon={CalendarRangeIcon}
        emptyTitle="The forecast is not built yet"
        emptyDescription="Projected net worth, a month-by-month outlook and a calendar of coming payments and planned events will show here."
      />
    </div>
  );
}

function ForecastPanel() {
  return (
    <>
      <PagePanelSection title="Horizon">
        <p className="text-sm text-muted-foreground">How many months ahead the forecast looks.</p>
      </PagePanelSection>
      <PagePanelSection title="Assumptions">
        <p className="text-sm text-muted-foreground">Spending basis, income, investment return and the cash warning threshold.</p>
      </PagePanelSection>
      <PagePanelSection title="Planned events">
        <p className="text-sm text-muted-foreground">One-off payments and income you expect.</p>
      </PagePanelSection>
    </>
  );
}

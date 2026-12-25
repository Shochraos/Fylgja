import { useId, useState } from 'react';
import { LayoutPanelSection } from '@/components/layout/LayoutPanelSection';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Field, FieldTitle } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Slider } from '@/components/ui/slider';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type CountedBuckets, useOverview } from '@/lib/dashboard-reads';
import { forecastDisplayCurrency } from '@/lib/forecast-currency';
import { useForecast } from '@/lib/forecast-reads';
import { forecastAccounts } from '@/lib/month-trend';
import { type DashboardViewOptions, useViewOptions } from '@/lib/view-options';
import { AssumptionFields } from './AssumptionFields';
import { MonthlyPayments } from './MonthlyPayments';
import { PlannedEvents } from './PlannedEventList';
import { SpendingBasisField } from './SpendingBasisField';

// The forecast page's right panel: the layout's edit mode, the horizon, the
// spending basis, the assumptions, the monthly payments and the planned
// events. It reads what the page reads (the options, the overview, the
// forecast), so both share one answer; the spending basis shows only when the
// page asks for a forecast, the monthly payments only once it is ready, and the
// monthly income not while the model makes the cash.

/** The longest horizon the forecast reads (`forecastMonths.max` in backend/src/forecast/forecast-types.ts). */
const maxHorizon = 36;

export function ForecastPanel() {
  const view = useViewOptions('forecast');
  const dashboard = useViewOptions('dashboard');
  const failed = [view, dashboard].filter((control) => control.options === undefined && control.isError);
  const [firstFailure] = failed;
  if (firstFailure !== undefined) {
    return (
      <div className="p-4">
        <ErrorAlert
          title="Page settings could not be loaded"
          message={messageFor(reasonOf(firstFailure.error))}
          onRetry={() => {
            for (const control of failed) control.retry();
          }}
        />
      </div>
    );
  }
  if (view.options === undefined || dashboard.options === undefined) return <PanelSkeleton />;
  const { horizon } = view.options;
  return (
    <>
      <LayoutPanelSection />
      <PagePanelSection title="Horizon">
        <HorizonSlider horizon={horizon} onCommit={(months) => view.change({ horizon: months })} />
      </PagePanelSection>
      <ForecastSettings horizon={horizon} dashboard={dashboard.options} />
    </>
  );
}

interface HorizonSliderProps {
  readonly horizon: number;
  readonly onCommit: (months: number) => void;
}

/** The months ahead: shown live while dragging, saved and read once the drag or key press ends. */
function HorizonSlider({ horizon, onCommit }: HorizonSliderProps) {
  const labelId = useId();
  const [moving, setMoving] = useState<number | null>(null);
  const [from, setFrom] = useState(horizon);
  // Adjusting state while rendering: a new stored horizon (saved here, or from the toggle) ends the moving value.
  // Radix reports a key press's commit before its change, and no commit for a drag back to the start.
  if (from !== horizon) {
    setFrom(horizon);
    setMoving(null);
  }
  const shown = moving ?? horizon;
  return (
    <Field>
      <div className="flex items-baseline justify-between">
        <FieldTitle id={labelId}>Months ahead</FieldTitle>
        <output aria-hidden="true" className="font-medium tabular-nums">
          {shown}
        </output>
      </div>
      <div className="py-1.5">
        <Slider
          min={1}
          max={maxHorizon}
          step={1}
          value={[shown]}
          onValueChange={([months]) => setMoving(months ?? null)}
          onValueCommit={([months]) => {
            if (months !== undefined && months !== horizon) onCommit(months);
          }}
          thumbProps={{ 'aria-labelledby': labelId, 'aria-valuetext': shown === 1 ? '1 month' : `${shown} months` }}
        />
      </div>
      <div aria-hidden="true" className="flex justify-between text-xs text-muted-foreground tabular-nums">
        <span>1</span>
        <span>12</span>
        <span>24</span>
        <span>36</span>
      </div>
    </Field>
  );
}

interface ForecastSettingsProps {
  readonly horizon: number;
  readonly dashboard: DashboardViewOptions;
}

/** The sections that need the overview: the forecast's accounts decide the basis section and the currency. */
function ForecastSettings({ horizon, dashboard }: ForecastSettingsProps) {
  const buckets: CountedBuckets = { investments: dashboard.countInvestments, liabilities: dashboard.subtractCreditCards };
  const overview = useOverview(buckets);
  const accounts = overview.data === undefined ? null : forecastAccounts(overview.data, dashboard.trendAccounts);
  const forecast = useForecast(horizon, accounts, buckets);
  if (overview.isPending) return <PanelSkeleton />;
  // A failed overview leaves the page's own error; the panel keeps the return and the event list.
  const currency = overview.data === undefined ? null : forecastDisplayCurrency(overview.data, accounts);
  const ready = forecast.data?.status === 'ready' ? forecast.data : null;
  // An asked forecast has to answer first, so that the field does not show and go again.
  const incomeCounts = accounts === null || (!forecast.isPending && ready?.cash.method !== 'model');
  return (
    <>
      {accounts === null ? null : (
        <PagePanelSection title="Spending basis">
          <SpendingBasis forecast={forecast} />
        </PagePanelSection>
      )}
      <PagePanelSection title="Assumptions">
        <AssumptionFields currency={currency} forecast={ready} incomeCounts={incomeCounts} />
      </PagePanelSection>
      {ready === null ? null : <MonthlyPayments forecast={ready} />}
      <PlannedEvents currency={currency} />
    </>
  );
}

/** The spending basis once the forecast answered: its choices, or why there are none yet. */
function SpendingBasis({ forecast }: { readonly forecast: ReturnType<typeof useForecast> }) {
  if (forecast.data === undefined) {
    return forecast.isError ? (
      <ErrorAlert
        title="Forecast could not be loaded"
        message={messageFor(reasonOf(forecast.error))}
        onRetry={() => void forecast.refetch()}
      />
    ) : (
      <div role="status" aria-busy="true" aria-label="Spending basis, loading" className="flex flex-col gap-3">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }
  if (forecast.data.status === 'notEnoughHistory') return <p className="text-sm text-muted-foreground">Not enough history yet</p>;
  return <SpendingBasisField forecast={forecast.data} />;
}

function PanelSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Page settings, loading" className="flex flex-col gap-4 p-4">
      <Skeleton className="h-5 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

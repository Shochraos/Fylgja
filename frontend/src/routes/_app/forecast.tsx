import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { ForecastCalendar } from '@/components/forecast/ForecastCalendar';
import { ForecastMonthGrid } from '@/components/forecast/ForecastMonthGrid';
import { ForecastSummary } from '@/components/forecast/ForecastSummary';
import { ForecastUnavailable } from '@/components/forecast/ForecastUnavailable';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { SectionSkeleton } from '@/components/states/SectionSkeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type CountedBuckets, type Overview, useOverview } from '@/lib/dashboard-reads';
import { type ReadyForecast, useForecast } from '@/lib/forecast-reads';
import { forecastAccounts } from '@/lib/month-trend';
import { type DashboardViewOptions, useViewOptions } from '@/lib/view-options';

// Where net worth and cash are heading under the rule-based forecast. The page
// reads its own options (the horizon) and the dashboard's (the trend accounts
// and the counted buckets), then the overview, and asks for a forecast only
// for cash accounts the forecast can read.
export const Route = createFileRoute('/_app/forecast')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Forecast · Finance Tracker' }] }),
  staticData: { title: 'Forecast', panel: { page: 'forecast', Content: ForecastPanel } },
  component: Forecast,
});

const failureTitle = 'Forecast could not be loaded';

function Forecast() {
  return (
    <div className="flex flex-col gap-6 @xl/main:gap-8">
      <ForecastOptions />
    </div>
  );
}

/** Waits for the page's and the dashboard's view options. */
function ForecastOptions() {
  const view = useViewOptions('forecast');
  const dashboard = useViewOptions('dashboard');
  if (view.options !== undefined && dashboard.options !== undefined) {
    return (
      <ForecastAccounts horizon={view.options.horizon} onHorizon={(horizon) => view.change({ horizon })} dashboard={dashboard.options} />
    );
  }
  const failed = [view, dashboard].filter((control) => control.options === undefined && control.isError);
  const [first] = failed;
  if (first !== undefined) {
    return (
      <ErrorAlert
        title={failureTitle}
        message={messageFor(reasonOf(first.error))}
        onRetry={() => {
          for (const control of failed) control.retry();
        }}
      />
    );
  }
  return <SectionSkeleton label="Forecast" />;
}

interface ForecastAccountsProps {
  readonly horizon: number;
  readonly onHorizon: (months: number) => void;
  readonly dashboard: DashboardViewOptions;
}

/** Reads the overview and picks the cash accounts: the dashboard's trend accounts, when the forecast can read them. */
function ForecastAccounts({ horizon, onHorizon, dashboard }: ForecastAccountsProps) {
  const buckets: CountedBuckets = { investments: dashboard.countInvestments, liabilities: dashboard.subtractCreditCards };
  const overview = useOverview(buckets);
  if (overview.isPending) return <SectionSkeleton label="Forecast" />;
  if (overview.isError) {
    return <ErrorAlert title={failureTitle} message={messageFor(reasonOf(overview.error))} onRetry={() => void overview.refetch()} />;
  }
  const accounts = forecastAccounts(overview.data, dashboard.trendAccounts);
  if (accounts === null) return <ForecastUnavailable reason="unavailable" chosenAccounts={dashboard.trendAccounts !== null} />;
  return <ForecastBody horizon={horizon} onHorizon={onHorizon} accounts={accounts} buckets={buckets} overview={overview.data} />;
}

interface ForecastBodyProps {
  readonly horizon: number;
  readonly onHorizon: (months: number) => void;
  readonly accounts: readonly string[];
  readonly buckets: CountedBuckets;
  readonly overview: Overview;
}

/** The forecast of the cash accounts over the stored horizon, or why there is none yet. */
function ForecastBody({ horizon, onHorizon, accounts, buckets, overview }: ForecastBodyProps) {
  const forecast = useForecast(horizon, accounts, buckets);
  if (forecast.data === undefined) {
    if (forecast.isError) {
      return <ErrorAlert title={failureTitle} message={messageFor(reasonOf(forecast.error))} onRetry={() => void forecast.refetch()} />;
    }
    return <SectionSkeleton label="Forecast" />;
  }
  if (forecast.data.status === 'notEnoughHistory') {
    return (
      <ForecastUnavailable
        reason="notEnoughHistory"
        completeMonths={forecast.data.completeMonths}
        requiredMonths={forecast.data.requiredMonths}
      />
    );
  }
  return (
    <ReadyForecastSections
      forecast={forecast.data}
      accounts={accounts}
      horizon={horizon}
      onHorizon={onHorizon}
      busy={forecast.isPlaceholderData}
      buckets={buckets}
      overview={overview}
    />
  );
}

interface ReadyForecastSectionsProps {
  readonly forecast: ReadyForecast;
  /** The cash accounts the forecast reads, for the calendar's days. */
  readonly accounts: readonly string[];
  readonly horizon: number;
  readonly onHorizon: (months: number) => void;
  readonly busy: boolean;
  readonly buckets: CountedBuckets;
  readonly overview: Overview;
}

/** The sections only a ready forecast fills: the summary, the month tiles and the calendar of the chosen month. */
function ReadyForecastSections({ forecast, accounts, horizon, onHorizon, busy, buckets, overview }: ReadyForecastSectionsProps) {
  const [month, chooseMonth] = useCalendarMonth(forecast);
  return (
    <>
      <ForecastSummary forecast={forecast} horizon={horizon} onHorizon={onHorizon} busy={busy} buckets={buckets} overview={overview} />
      <ForecastMonthGrid forecast={forecast} selected={month} onSelect={chooseMonth} />
      <ForecastCalendar forecast={forecast} month={month} onMonth={chooseMonth} accounts={accounts} />
    </>
  );
}

/**
 * The calendar's month, kept on this page only: the current month until the user picks another, and the current
 * month again once a shorter horizon no longer lists the pick.
 */
function useCalendarMonth(forecast: ReadyForecast): readonly [string, (month: string) => void] {
  const current = forecast.months[0]?.month ?? forecast.today.slice(0, 7);
  const [chosen, setChosen] = useState<string | null>(null);
  const listed = chosen !== null && forecast.months.some(({ month }) => month === chosen);
  // Adjusting state while rendering: the dropped pick is forgotten, so a longer horizon later starts at the current month too.
  if (chosen !== null && !listed) setChosen(null);
  return [listed ? chosen : current, setChosen];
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

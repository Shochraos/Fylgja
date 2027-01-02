import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { useId } from 'react';
import { ForecastChange } from '@/components/forecast/ForecastChange';
import { ForecastWithHistory, pastMonths } from '@/components/forecast/ForecastWithHistory';
import { NoForecast } from '@/components/forecast/NoForecast';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { CardAction, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type CountedBuckets, type Overview, useNetWorthHistory } from '@/lib/dashboard-reads';
import { horizonTitle } from '@/lib/forecast-figures';
import { type ReadyForecast, useForecast } from '@/lib/forecast-reads';
import { forecastAccounts } from '@/lib/month-trend';
import { cn } from '@/lib/utils';
import { type DashboardViewOptions, useViewOptions } from '@/lib/view-options';
import { HeadlineAmount } from './HeadlineAmount';
import { NotCountedNote } from './NotCountedNote';

// The dashboard's Net worth forecast card: the Forecast page's summary without
// its horizon toggle and stats, for that page's stored horizon and the
// dashboard's own trend accounts and counted buckets, so it starts at the net
// worth the dashboard shows. The size step sets the chart's height.

interface NetWorthForecastCardProps {
  readonly options: DashboardViewOptions;
  /** The overview the page already read with the same counted buckets. */
  readonly overview: Overview;
  readonly step: number;
}

export function NetWorthForecastCard({ options, overview, step }: NetWorthForecastCardProps) {
  const headingId = useId();
  const view = useViewOptions('forecast');
  const horizon = view.options?.horizon;
  const accounts = forecastAccounts(overview, options.trendAccounts);
  const buckets: CountedBuckets = { investments: options.countInvestments, liabilities: options.subtractCreditCards };
  // Without its horizon, or for accounts the forecast refuses, nothing is read.
  const forecast = useForecast(horizon ?? 0, horizon === undefined ? null : accounts, buckets);
  const answer = horizon === undefined || accounts === null ? undefined : forecast.data;
  const ready = answer?.status === 'ready' ? answer : null;
  // The chart's own read, shared here to tell whether its past months are still the previous ones.
  const history = useNetWorthHistory(pastMonths, buckets, ready !== null);
  const months = ready === null ? horizon : ready.months.length - 1;
  const title = months === undefined ? 'Net worth forecast' : horizonTitle(months);

  const body = () => {
    if (horizon === undefined)
      return view.isError ? <Failure error={view.error} onRetry={view.retry} /> : <Loading title={title} step={step} />;
    if (accounts === null) return <NoForecast why={{ reason: 'unavailable', chosenAccounts: options.trendAccounts !== null }} level={3} />;
    if (ready !== null) return <Figures forecast={ready} overview={overview} buckets={buckets} step={step} />;
    if (answer?.status === 'notEnoughHistory') {
      const { completeMonths, requiredMonths } = answer;
      return <NoForecast why={{ reason: 'notEnoughHistory', completeMonths, requiredMonths }} level={3} />;
    }
    return forecast.isError ? (
      <Failure error={forecast.error} onRetry={() => void forecast.refetch()} />
    ) : (
      <Loading title={title} step={step} />
    );
  };

  return (
    // Another horizon, other accounts or other counted items keep the previous answers on screen until theirs arrive.
    <GridCard
      labelledBy={headingId}
      busy={ready !== null && (forecast.isPlaceholderData || history.isPlaceholderData)}
      header={
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            {title}
          </h2>
          <CardAction>
            <Button asChild size="sm" variant="ghost" className="-mr-2">
              <Link to="/forecast">
                Forecast
                <ArrowRightIcon aria-hidden="true" strokeWidth={1.75} />
              </Link>
            </Button>
          </CardAction>
        </CardHeader>
      }
    >
      <CardContent className="set-height:flex set-height:grow set-height:flex-col">{body()}</CardContent>
    </GridCard>
  );
}

interface FiguresProps {
  readonly forecast: ReadyForecast;
  readonly overview: Overview;
  readonly buckets: CountedBuckets;
  readonly step: number;
}

function Figures({ forecast, overview, buckets, step }: FiguresProps) {
  return (
    <div className="flex flex-col gap-5 set-height:grow">
      <div>
        <HeadlineAmount amountMinor={forecast.summary.netWorthMinor} currency={forecast.currency} />
        <ForecastChange forecast={forecast} />
      </div>
      <NotCountedNote overview={overview} missing={forecast.missing} />
      <ForecastWithHistory forecast={forecast} buckets={buckets} step={step} />
    </div>
  );
}

function Failure({ error, onRetry }: { readonly error: Error | null; readonly onRetry: () => void }) {
  return <ErrorAlert title="Forecast could not be loaded" message={messageFor(reasonOf(error))} onRetry={onRetry} />;
}

function Loading({ title, step }: { readonly title: string; readonly step: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={`${title}, loading`} className="flex flex-col gap-5 set-height:grow">
      <Skeleton className="h-14 w-48" />
      <Skeleton
        className={cn(
          'w-full set-height:h-auto set-height:min-h-40 set-height:grow',
          step <= 0 ? 'h-48' : step === 1 ? 'h-60 @2xl/card:h-72' : 'h-72 @2xl/card:h-88',
        )}
      />
    </div>
  );
}

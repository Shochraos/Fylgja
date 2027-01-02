import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type CountedBuckets, useNetWorthHistory } from '@/lib/dashboard-reads';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { historyBars } from '@/lib/net-worth-figures';
import { cn } from '@/lib/utils';
import { NetWorthForecastChart } from './NetWorthForecastChart';

/** How far back the chart's actual line reaches, in month ends. */
export const pastMonths = 6;

interface ForecastWithHistoryProps {
  readonly forecast: ReadyForecast;
  /** What the figures count, for the net worth history. */
  readonly buckets: CountedBuckets;
  /** The card's size step: the chart's height. */
  readonly step: number;
}

/** The forecast chart over the last month ends' net worth, with its own loading and error states. */
export function ForecastWithHistory({ forecast, buckets, step }: ForecastWithHistoryProps) {
  const history = useNetWorthHistory(pastMonths, buckets);
  if (history.isPending) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label="Net worth forecast chart, loading"
        className="set-height:flex set-height:grow set-height:flex-col"
      >
        <Skeleton
          className={cn(
            'w-full set-height:h-auto set-height:min-h-40 set-height:grow',
            step <= 0 ? 'h-48' : step === 1 ? 'h-52 @2xl/card:h-64' : 'h-72 @2xl/card:h-88',
          )}
        />
      </div>
    );
  }
  if (history.isError) {
    return (
      <ErrorAlert
        title="Net worth history could not be loaded"
        message={messageFor(reasonOf(history.error))}
        onRetry={() => void history.refetch()}
      />
    );
  }
  return (
    <NetWorthForecastChart
      history={historyBars(history.data.points, forecast.currency)}
      forecast={forecast}
      heightClassName={step <= 0 ? 'h-48' : step === 1 ? 'h-60 @2xl/card:h-72' : 'h-72 @2xl/card:h-88'}
    />
  );
}

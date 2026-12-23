import { TriangleAlertIcon } from 'lucide-react';
import { useId } from 'react';
import { HeadlineAmount } from '@/components/dashboard/HeadlineAmount';
import { NotCountedNote } from '@/components/dashboard/NotCountedNote';
import { GridCard } from '@/components/layout/GridCard';
import { CardContent } from '@/components/ui/card';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { compactAmount } from '@/lib/compact-amount';
import type { CountedBuckets, Overview } from '@/lib/dashboard-reads';
import { horizonTitle, monthsText, summaryDescription } from '@/lib/forecast-figures';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { formatMonth } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { hiddenAmount, useAmountsHidden, useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { ForecastChange } from './ForecastChange';
import { ForecastWithHistory } from './ForecastWithHistory';

// The forecast page's summary: the net worth at the horizon with its change
// from today, the basis and assumptions behind it, the stats, the horizon
// toggle and the chart of past and forecast net worth. The size step, or the
// room at a set height, sets the chart's height.

/** The horizons the toggle offers; the panel's slider reaches every month from 1 to 36. */
const horizons = [3, 6, 12, 24, 36] as const;

interface ForecastSummaryProps {
  readonly forecast: ReadyForecast;
  /** The stored horizon, which may run ahead of the answer shown while its forecast loads. */
  readonly horizon: number;
  readonly onHorizon: (months: number) => void;
  /** A new horizon's forecast is loading; the previous answer stays on screen. */
  readonly busy: boolean;
  /** What the figures count, for the net worth history. */
  readonly buckets: CountedBuckets;
  /** The overview the page read with the same buckets: the names of the items the forecast leaves out. */
  readonly overview: Overview;
  /** The card's size step: the chart's height. */
  readonly step: number;
}

export function ForecastSummary({ forecast, horizon, onHorizon, busy, buckets, overview, step }: ForecastSummaryProps) {
  const headingId = useId();
  const locale = useLocale();
  const shown = useShownAmount();
  const { currency, summary } = forecast;
  const months = forecast.months.length - 1;

  return (
    <GridCard
      labelledBy={headingId}
      busy={busy}
      header={
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5">
          {/* Grows from 16rem, so the horizon stays beside the title while the description wraps beside it. */}
          <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
            <h2 id={headingId} className="text-base leading-snug font-semibold">
              {horizonTitle(months)}
            </h2>
            <p className="text-sm text-muted-foreground">{summaryDescription(forecast, (minor) => shown(minor, currency), locale)}</p>
          </div>
          <HorizonToggle horizon={horizon} onHorizon={onHorizon} />
        </div>
      }
    >
      <CardContent className="set-height:flex set-height:grow set-height:flex-col">
        <div className="flex flex-col gap-5 set-height:grow">
          <div className="flex flex-col gap-4 @5xl/card:flex-row @5xl/card:items-end @5xl/card:justify-between">
            <div className="shrink-0">
              <HeadlineAmount amountMinor={summary.netWorthMinor} currency={currency} />
              <ForecastChange forecast={forecast} />
            </div>
            <Stats forecast={forecast} />
          </div>
          <NotCountedNote overview={overview} missing={forecast.missing} />
          <ForecastWithHistory forecast={forecast} buckets={buckets} step={step} />
        </div>
      </CardContent>
    </GridCard>
  );
}

interface HorizonToggleProps {
  readonly horizon: number;
  readonly onHorizon: (months: number) => void;
}

/** The horizons as one group; a stored horizon off the list leaves no item pressed. */
function HorizonToggle({ horizon, onHorizon }: HorizonToggleProps) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      spacing={0}
      aria-label="Horizon"
      value={horizons.some((months) => months === horizon) ? String(horizon) : ''}
      onValueChange={(next) => {
        // A single toggle group answers "" when the pressed item is pressed again; the horizon stays.
        const months = horizons.find((option) => String(option) === next);
        if (months !== undefined && months !== horizon) onHorizon(months);
      }}
    >
      {horizons.map((months) => (
        <ToggleGroupItem key={months} value={String(months)} aria-label={`${months} months`}>
          {months}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/**
 * Likely range, saved per month, investment growth and the lowest cash with its month; while the model makes the cash
 * forecast, also the length of the balances it read and how far it missed the past.
 */
function Stats({ forecast }: { readonly forecast: ReadyForecast }) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const signed = useShownChange();
  const { currency, summary, cash } = forecast;
  const compact = (minor: string) => (hidden ? hiddenAmount : compactAmount(minor, currency, locale));
  const { lowestCash } = summary;
  // The lowest cash of the horizon is its month's low, so that month says whether it falls below the warning.
  const warns = forecast.months.find(({ month }) => lowestCash.day.startsWith(month))?.belowWarning === true;
  return (
    <dl
      className={cn(
        'grid grid-cols-2 gap-x-6 gap-y-3 text-sm @5xl/card:gap-x-8 @5xl/card:whitespace-nowrap',
        cash.method === 'model' ? '@xl/card:grid-cols-3' : '@xl/card:grid-cols-4',
      )}
    >
      <Stat label="Likely range">{`${compact(summary.lowMinor)} to ${compact(summary.highMinor)}`}</Stat>
      <Stat label="Saved per month">{signed(summary.savedPerMonthMinor, currency)}</Stat>
      <Stat label="Investment growth">{signed(summary.investmentGrowthMinor, currency)}</Stat>
      <Stat label={`Lowest cash, ${formatMonth(lowestCash.day, locale, 'short')}`} warns={warns}>
        {shown(lowestCash.amountMinor, currency)}
      </Stat>
      {cash.method === 'model' ? <Stat label="Cash history">{monthsText(cash.historyMonths)}</Stat> : null}
      {cash.method === 'model' && cash.accuracy !== null ? (
        <Stat label="Average miss after 30 days">{shown(cash.accuracy.averageMissMinor, currency)}</Stat>
      ) : null}
    </dl>
  );
}

interface StatProps {
  readonly label: string;
  readonly children: string;
  /** The figure falls below the user's cash warning. */
  readonly warns?: boolean;
}

function Stat({ label, children, warns = false }: StatProps) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('mt-1 flex items-center gap-1 font-medium tabular-nums', warns && 'text-warning-foreground')}>
        {warns ? <TriangleAlertIcon aria-hidden="true" strokeWidth={2} className="size-4" /> : null}
        {children}
        {warns ? <span className="sr-only">, below your warning</span> : null}
      </dd>
    </div>
  );
}

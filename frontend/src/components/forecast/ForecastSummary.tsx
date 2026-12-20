import { ArrowDownRightIcon, ArrowUpRightIcon, TriangleAlertIcon } from 'lucide-react';
import { useId } from 'react';
import { changeTone } from '@/components/dashboard/change-tone';
import { HeadlineAmount } from '@/components/dashboard/HeadlineAmount';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { separatorsOf } from '@/lib/amount-input';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { compactAmount } from '@/lib/compact-amount';
import { type CountedBuckets, type Overview, useNetWorthHistory } from '@/lib/dashboard-reads';
import { changePercent, horizonTitle, summaryDescription } from '@/lib/forecast-figures';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { formatMonth } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { historyBars, itemNames } from '@/lib/net-worth-figures';
import { hiddenAmount, useAmountsHidden, useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { NetWorthForecastChart } from './NetWorthForecastChart';

// The forecast page's summary: the net worth at the horizon with its change
// from today, the basis and assumptions behind it, four stats, the horizon
// toggle and the chart of past and forecast net worth. The size step sets the
// chart's height.

/** The horizons the toggle offers; the panel's slider reaches every month from 1 to 36. */
const horizons = [3, 6, 12, 24, 36] as const;

/** How far back the chart's actual line reaches, in month ends. */
const pastMonths = 6;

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
  const horizonMonth = forecast.months.at(-1)?.month ?? forecast.today.slice(0, 7);
  const missingNames = itemNames(overview, forecast.missing);

  return (
    <section aria-labelledby={headingId} aria-busy={busy || undefined}>
      <Card>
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
        <CardContent>
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-4 @5xl/card:flex-row @5xl/card:items-end @5xl/card:justify-between">
              <div className="shrink-0">
                <HeadlineAmount amountMinor={summary.netWorthMinor} currency={currency} />
                <Change forecast={forecast} by={formatMonth(horizonMonth, locale, 'long')} />
              </div>
              <Stats forecast={forecast} />
            </div>
            {missingNames.length === 0 ? null : (
              <p className="text-sm text-muted-foreground">
                Not counted: {new Intl.ListFormat(locale, { type: 'conjunction' }).format(missingNames)}, no balance yet.
              </p>
            )}
            <Chart forecast={forecast} buckets={buckets} step={step} />
          </div>
        </CardContent>
      </Card>
    </section>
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

/** The change from today to the horizon, with its share of today's net worth, and the month it reaches. */
function Change({ forecast, by }: { readonly forecast: ReadyForecast; readonly by: string }) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const signed = useShownChange();
  const { changeMinor } = forecast.summary;
  const change = BigInt(changeMinor);
  // The share reads the size of the change, so it hides with the amounts.
  const percent = hidden ? null : changePercent(changeMinor, forecast.start.netWorthMinor);
  // With the decimal separator of the amounts beside it (Chromium writes en-DE percentages as "12,3 %").
  const share =
    percent === null ? '' : ` (${percent.replace('-', '\u2212').replace('.', separatorsOf(locale, forecast.currency).decimal)}%)`;
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm">
      <span className={cn('flex items-center gap-1 font-medium tabular-nums', changeTone(changeMinor))}>
        {change > 0n ? <ArrowUpRightIcon aria-hidden="true" strokeWidth={2} /> : null}
        {change < 0n ? <ArrowDownRightIcon aria-hidden="true" strokeWidth={2} /> : null}
        {signed(changeMinor, forecast.currency)}
        {share}
      </span>
      <span className="text-muted-foreground">by {by}</span>
    </p>
  );
}

/** Likely range, saved per month, investment growth and the lowest cash with its month. */
function Stats({ forecast }: { readonly forecast: ReadyForecast }) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const signed = useShownChange();
  const { currency, summary } = forecast;
  const compact = (minor: string) => (hidden ? hiddenAmount : compactAmount(minor, currency, locale));
  const { lowestCash } = summary;
  // The lowest cash of the horizon is its month's low, so that month says whether it falls below the warning.
  const warns = forecast.months.find(({ month }) => lowestCash.day.startsWith(month))?.belowWarning === true;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm @xl/card:grid-cols-4 @5xl/card:gap-x-8 @5xl/card:whitespace-nowrap">
      <Stat label="Likely range">{`${compact(summary.lowMinor)} to ${compact(summary.highMinor)}`}</Stat>
      <Stat label="Saved per month">{signed(summary.savedPerMonthMinor, currency)}</Stat>
      <Stat label="Investment growth">{signed(summary.investmentGrowthMinor, currency)}</Stat>
      <Stat label={`Lowest cash, ${formatMonth(lowestCash.day, locale, 'short')}`} warns={warns}>
        {shown(lowestCash.amountMinor, currency)}
      </Stat>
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

/** The chart over the last month ends' net worth, with its own loading and error states. */
function Chart({
  forecast,
  buckets,
  step,
}: {
  readonly forecast: ReadyForecast;
  readonly buckets: CountedBuckets;
  /** The card's size step: the chart's height, step 1 as before steps. */
  readonly step: number;
}) {
  const history = useNetWorthHistory(pastMonths, buckets);
  if (history.isPending) {
    return (
      <div role="status" aria-busy="true" aria-label="Net worth forecast chart, loading">
        <Skeleton className={step <= 0 ? 'h-48 w-full' : step === 1 ? 'h-52 w-full @2xl/card:h-64' : 'h-72 w-full @2xl/card:h-88'} />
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

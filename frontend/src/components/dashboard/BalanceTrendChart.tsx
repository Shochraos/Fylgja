import { Area, AreaChart, CartesianGrid, DefaultZIndexes, ReferenceArea, ReferenceDot, ReferenceLine, XAxis, YAxis } from 'recharts';
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { fractionDigitsOf } from '@/lib/currency-digits';
import type { CashBalance } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { type ChartProjection, isWeekend } from '@/lib/month-trend';
import { useAmountsHidden, useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { DayRuler } from './DayRuler';
import { IncomeMarker, LowMarker, TodayMarker } from './TrendMarkers';

// The month trend's stepped balance chart over its day ruler. Day d fills the
// column between x = d - 1 and x = d: a step starts at its left edge and holds
// until the next day's. Days without a balance, such as those before the first
// read, and days after today draw nothing; the dashed projection starts on
// today's step and runs to the month end.
// Coordinates are whole minor units (`Number(amountMinor)`); every amount
// shown is formatted from the minor-unit string, or masked.

/** The y axis's width, which is also the day ruler's left inset (`ml-14`). */
const trendAxisWidth = 56;

const seriesKeys = ['balance', 'previous', 'projection'] as const;
type SeriesKey = (typeof seriesKeys)[number];

type Series = readonly (string | null)[];
type Columns = Readonly<Record<SeriesKey, Series>>;

type PointValues = { readonly [K in SeriesKey]: number | null } & { readonly [K in SeriesKey as `${K}Minor`]: string | null };

type TrendPoint = PointValues & {
  readonly x: number;
  /** The day this point's values belong to, for the tooltip; `null` on none. */
  readonly day: string | null;
};

const plotted = (minor: string | null) => (minor === null ? null : Number(minor));

/** Each series' plotted value from `value` and its amount from `minor`. */
function pointValues(columns: Columns, value: (series: Series) => string | null, minor: (series: Series) => string | null): PointValues {
  const { balance, previous, projection } = columns;
  return {
    balance: plotted(value(balance)),
    balanceMinor: minor(balance),
    previous: plotted(value(previous)),
    previousMinor: minor(previous),
    projection: plotted(value(projection)),
    projectionMinor: minor(projection),
  };
}

/**
 * One point per column edge, named after the day that starts there. Where a
 * known day is followed by an unknown one, an extra point at the same edge,
 * named after the known day, closes its step before the gap, so that day keeps
 * its column and the gap stays empty.
 */
function trendPoints(days: readonly string[], columns: Columns): TrendPoint[] {
  const points: TrendPoint[] = [];
  const valueAt = (series: Series, index: number) => series[index] ?? null;
  const closes = (series: Series, x: number) => x > 0 && valueAt(series, x) === null && valueAt(series, x - 1) !== null;
  const ended = (series: Series, x: number) => valueAt(series, x) ?? valueAt(series, x - 1);
  for (let x = 0; x <= days.length; x += 1) {
    if (seriesKeys.some((key) => closes(columns[key], x))) {
      const values = pointValues(
        columns,
        (series) => ended(series, x),
        (series) => valueAt(series, x - 1),
      );
      points.push({ x, day: days[x - 1] ?? null, ...values });
    }
    const day = days[x];
    if (day === undefined) break;
    const values = pointValues(
      columns,
      (series) => valueAt(series, x),
      (series) => valueAt(series, x),
    );
    points.push({ x, day, ...values });
  }
  return points;
}

/** An axis value: whole units of `currency`, compact (`€6K`). */
function axisAmount(value: number, currency: string, locale: string): string {
  const whole = BigInt(Math.round(value)) / 10n ** BigInt(fractionDigitsOf(currency, locale));
  return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 })
    .format(whole)
    .replace('-', '\u2212');
}

interface BalanceTrendChartProps {
  readonly cash: CashBalance & { readonly currency: string };
  /** Today when it lies in the month shown. */
  readonly today: string | null;
  readonly compare: boolean;
  readonly shadeWeekends: boolean;
  /** The name of the month before, for the dotted series. */
  readonly previousLabel: string;
  /** The chart's text alternative: its main finding. */
  readonly label: string;
  /** The projection to the month end, in the current month with the option on and a ready forecast. */
  readonly projection: ChartProjection | null;
  /** The chart's height classes, from the card's size step. */
  readonly heightClassName: string;
}

export function BalanceTrendChart({
  cash,
  today,
  compare,
  shadeWeekends,
  previousLabel,
  label,
  projection,
  heightClassName,
}: BalanceTrendChartProps) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const signed = useShownChange();
  const { currency } = cash;
  const days = cash.days.map(({ day }) => day);
  const balances = cash.days.map(({ amountMinor }) => amountMinor);
  // A longer month holds the month before's last balance on its extra days, so the dotted line spans the month.
  const previousAt = (index: number) => cash.previousDays[Math.min(index, cash.previousDays.length - 1)]?.amountMinor ?? null;
  const previous = cash.days.map((_, index) => (compare ? previousAt(index) : null));
  const projected = projection?.series ?? [];
  const points = trendPoints(days, { balance: balances, previous, projection: projected });
  const values = points.flatMap((point) => seriesKeys.map((key) => point[key])).filter((value) => value !== null);
  const lowest = Math.min(0, ...values);
  const todayIndex = today === null ? -1 : days.indexOf(today);
  const todayMinor = balances[todayIndex] ?? null;
  const todayTag = hidden || todayMinor === null ? 'Today' : `Today ${shown(todayMinor, currency)}`;
  const low = projection?.low ?? null;
  const lowIndex = low === null ? -1 : days.indexOf(low.day);
  const income = projection?.income ?? null;
  const incomeIndex = income === null ? -1 : days.indexOf(income.day);
  const incomeCash = projected[incomeIndex] ?? null;
  const config = {
    balance: { label: 'Balance', color: 'var(--chart-1)' },
    previous: { label: previousLabel, color: 'var(--muted-foreground)' },
  } satisfies ChartConfig;

  return (
    <div role="img" aria-label={label} className="flex flex-col set-height:grow">
      <ChartContainer fill config={config} aria-hidden="true" className={cn('aspect-auto w-full set-height:min-h-28', heightClassName)}>
        <AreaChart data={points} margin={{ top: 8, right: 0, bottom: 0, left: 0 }} accessibilityLayer={false}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          {shadeWeekends
            ? days.map((day, index) =>
                isWeekend(day) ? (
                  <ReferenceArea
                    key={day}
                    data-marker="weekend"
                    x1={index}
                    x2={index + 1}
                    fill="var(--muted)"
                    strokeOpacity={0}
                    ifOverflow="hidden"
                    // Under the grid lines, which stay visible across the bands.
                    zIndex={DefaultZIndexes.grid - 1}
                  />
                ) : null,
              )
            : null}
          <XAxis type="number" dataKey="x" domain={[0, days.length]} hide />
          <YAxis
            width={trendAxisWidth}
            domain={[lowest, 'auto']}
            axisLine={false}
            tickLine={false}
            tick={hidden ? false : { fill: 'var(--muted-foreground)' }}
            tickFormatter={(value: number) => axisAmount(value, currency, locale)}
          />
          {compare ? (
            <Area
              data-series="previous"
              dataKey="previous"
              type="stepAfter"
              stroke="var(--color-previous)"
              strokeWidth={1.5}
              strokeDasharray="2 3"
              strokeLinecap="round"
              fill="none"
              isAnimationActive={false}
              activeDot={false}
            />
          ) : null}
          {projection === null ? null : (
            <Area
              data-series="projection"
              dataKey="projection"
              type="stepAfter"
              stroke="var(--color-balance)"
              strokeWidth={1.5}
              strokeDasharray="4 4"
              fill="var(--color-balance)"
              fillOpacity={0.05}
              isAnimationActive={false}
              activeDot={false}
            />
          )}
          <Area
            data-series="balance"
            dataKey="balance"
            type="stepAfter"
            stroke="var(--color-balance)"
            strokeWidth={2}
            fill="var(--color-balance)"
            fillOpacity={0.15}
            isAnimationActive={false}
            activeDot={false}
          />
          {todayIndex === -1 ? null : (
            <ReferenceLine data-marker="today" x={todayIndex + 0.5} stroke="var(--foreground)" strokeOpacity={0.35} strokeDasharray="2 3" />
          )}
          {todayIndex === -1 || todayMinor === null ? null : (
            <ReferenceDot
              x={todayIndex + 0.5}
              y={Number(todayMinor)}
              r={5}
              shape={({ cx, cy }) => <TodayMarker cx={cx} cy={cy} tag={todayTag} />}
            />
          )}
          {low === null || lowIndex === -1 ? null : (
            <ReferenceDot
              x={lowIndex + 0.5}
              y={Number(low.amountMinor)}
              r={4}
              shape={({ cx, cy }) => <LowMarker cx={cx} cy={cy} tag={hidden ? 'Low' : `Low ${shown(low.amountMinor, currency)}`} />}
            />
          )}
          {income === null || incomeCash === null ? null : (
            // On the edge where the income's step rises.
            <ReferenceDot
              x={incomeIndex}
              y={Number(incomeCash)}
              r={0}
              shape={({ cx, cy }) => (
                <IncomeMarker cx={cx} cy={cy} tag={hidden ? income.name : `${income.name} ${signed(income.amountMinor, currency)}`} />
              )}
            />
          )}
          <ChartTooltip
            cursor={false}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as TrendPoint | undefined;
              if (!active || point === undefined || point.day === null) return null;
              return (
                <div className="grid min-w-32 gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
                  {/* The heading names the month and year; the tooltip names the day alone. */}
                  <p className="font-medium">{formatDay(point.day, locale, point.day)}</p>
                  <TooltipRow series="balance" name="Balance" value={point.balanceMinor} shown={(minor) => shown(minor, currency)} />
                  {point.balanceMinor === null ? (
                    <TooltipRow
                      series="projection"
                      name="Projection"
                      value={point.projectionMinor}
                      shown={(minor) => shown(minor, currency)}
                    />
                  ) : null}
                  {compare ? (
                    <TooltipRow
                      series="previous"
                      name={previousLabel}
                      value={point.previousMinor}
                      shown={(minor) => shown(minor, currency)}
                    />
                  ) : null}
                </div>
              );
            }}
          />
        </AreaChart>
      </ChartContainer>
      <DayRuler days={days} today={today} />
    </div>
  );
}

const swatches = { balance: 'bg-chart-1', previous: 'bg-muted-foreground', projection: 'bg-chart-1' } as const;

interface TooltipRowProps {
  readonly series: keyof typeof swatches;
  readonly name: string;
  readonly value: string | null;
  readonly shown: (minor: string) => string;
}

function TooltipRow({ series, name, value, shown }: TooltipRowProps) {
  if (value === null) return null;
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-xs', swatches[series])} />
      <span className="flex-1 text-muted-foreground">{name}</span>
      <span className="font-medium text-foreground tabular-nums">{shown(value)}</span>
    </div>
  );
}

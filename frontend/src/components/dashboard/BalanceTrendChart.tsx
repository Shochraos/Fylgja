import { Area, AreaChart, CartesianGrid, DefaultZIndexes, ReferenceArea, ReferenceDot, ReferenceLine, XAxis, YAxis } from 'recharts';
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { fractionDigitsOf } from '@/lib/currency-digits';
import type { CashBalance } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { isWeekend } from '@/lib/month-trend';
import { useAmountsHidden, useShownAmount } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { DayRuler } from './DayRuler';

// The month trend's stepped balance chart over its day ruler. Day d fills the
// column between x = d - 1 and x = d: a step starts at its left edge and holds
// until the next day's. Unknown days, and days after today, draw nothing.
// Coordinates are whole minor units (`Number(amountMinor)`); every amount
// shown is formatted from the minor-unit string, or masked.

/** The y axis's width, which is also the day ruler's left inset (`ml-14`). */
const trendAxisWidth = 56;

/** The today tag's box: wide enough for "Today" and a long amount. */
const tagWidth = 168;
const tagHeight = 22;

interface TodayMarkerProps {
  readonly cx: number | undefined;
  readonly cy: number | undefined;
  /** "Today €1,284.50", or "Today" while amounts are hidden. */
  readonly tag: string;
}

/**
 * Today's dot on the balance line and, from 42rem of the page's width, its tag
 * below and to the left of the dot (to the right early in the month, above it
 * near the bottom of the plot).
 */
function TodayMarker({ cx, cy, tag }: TodayMarkerProps) {
  if (cx === undefined || cy === undefined) return null;
  const leftward = cx > tagWidth + 12;
  const below = cy < 120;
  return (
    <g>
      <circle data-marker="today" cx={cx} cy={cy} r={5} fill="var(--color-balance)" stroke="var(--card)" strokeWidth={2} />
      <foreignObject
        data-marker="today-tag"
        x={leftward ? cx - tagWidth - 6 : cx + 6}
        y={below ? cy + 8 : cy - tagHeight - 8}
        width={tagWidth}
        height={tagHeight}
        className="@max-2xl/main:hidden"
      >
        <div className={cn('flex', leftward ? 'justify-end' : 'justify-start')}>
          <span className="rounded-sm bg-foreground px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-background tabular-nums">
            {tag}
          </span>
        </div>
      </foreignObject>
    </g>
  );
}

interface TrendPoint {
  readonly x: number;
  /** The day this point's values belong to, for the tooltip; `null` on none. */
  readonly day: string | null;
  readonly balance: number | null;
  readonly balanceMinor: string | null;
  readonly previous: number | null;
  readonly previousMinor: string | null;
}

const plotted = (minor: string | null) => (minor === null ? null : Number(minor));

type Series = readonly (string | null)[];

/**
 * One point per column edge, named after the day that starts there. Where a
 * known day is followed by an unknown one, an extra point at the same edge,
 * named after the known day, closes its step before the gap, so that day keeps
 * its column and the gap stays empty.
 */
function trendPoints(days: readonly string[], balances: Series, previous: Series): TrendPoint[] {
  const points: TrendPoint[] = [];
  const valueAt = (series: Series, index: number) => series[index] ?? null;
  const closes = (series: Series, x: number) => x > 0 && valueAt(series, x) === null && valueAt(series, x - 1) !== null;
  const ended = (series: Series, x: number) => valueAt(series, x) ?? valueAt(series, x - 1);
  for (let x = 0; x <= days.length; x += 1) {
    if (closes(balances, x) || closes(previous, x)) {
      points.push({
        x,
        day: days[x - 1] ?? null,
        balance: plotted(ended(balances, x)),
        balanceMinor: valueAt(balances, x - 1),
        previous: plotted(ended(previous, x)),
        previousMinor: valueAt(previous, x - 1),
      });
    }
    const day = days[x];
    if (day === undefined) break;
    const balanceMinor = valueAt(balances, x);
    const previousMinor = valueAt(previous, x);
    points.push({ x, day, balance: plotted(balanceMinor), balanceMinor, previous: plotted(previousMinor), previousMinor });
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
}

export function BalanceTrendChart({ cash, today, compare, shadeWeekends, previousLabel, label }: BalanceTrendChartProps) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const { currency } = cash;
  const days = cash.days.map(({ day }) => day);
  const balances = cash.days.map(({ amountMinor }) => amountMinor);
  // A longer month holds the month before's last balance on its extra days, so the dotted line spans the month.
  const previousAt = (index: number) => cash.previousDays[Math.min(index, cash.previousDays.length - 1)]?.amountMinor ?? null;
  const previous = cash.days.map((_, index) => (compare ? previousAt(index) : null));
  const points = trendPoints(days, balances, previous);
  const values = points.flatMap(({ balance, previous: before }) => [balance, before]).filter((value) => value !== null);
  const lowest = Math.min(0, ...values);
  const todayIndex = today === null ? -1 : days.indexOf(today);
  const todayMinor = balances[todayIndex] ?? null;
  const todayTag = hidden || todayMinor === null ? 'Today' : `Today ${shown(todayMinor, currency)}`;
  const config = {
    balance: { label: 'Balance', color: 'var(--chart-1)' },
    previous: { label: previousLabel, color: 'var(--muted-foreground)' },
  } satisfies ChartConfig;

  return (
    <div role="img" aria-label={label} className="flex flex-col">
      <ChartContainer config={config} aria-hidden="true" className="aspect-auto h-48 w-full @2xl/main:h-60">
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

const swatches = { balance: 'bg-chart-1', previous: 'bg-muted-foreground' } as const;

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

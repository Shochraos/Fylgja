import type { ReactNode } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  DefaultZIndexes,
  Line,
  ReferenceArea,
  ReferenceDot,
  ReferenceLine,
  usePlotArea,
  XAxis,
  YAxis,
} from 'recharts';
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { compactAmount } from '@/lib/compact-amount';
import { type ChartPoint, forecastChartPoints } from '@/lib/forecast-figures';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { formatDay, formatMonth } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import type { HistoryBar } from '@/lib/net-worth-figures';
import { useAmountsHidden, useShownAmount } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

// The forecast summary's chart, placed by date: the net worth the history
// recorded as a solid line through today, the forecast at each listed month's
// end as a dashed line from today on, the likely range as a band around it,
// a dot on each month end whose month has planned events and a hollow mark at
// the horizon. Coordinates are whole minor units (`Number(amountMinor)`);
// every amount shown is formatted from the minor-unit string, or masked.

const config = {
  netWorth: { label: 'Net worth', color: 'var(--chart-1)' },
  event: { label: 'Planned event', color: 'var(--chart-5)' },
} satisfies ChartConfig;

/** The y axis's width. */
const axisWidth = 56;
/** Room after the horizon's mark, in time: the forecast's shading runs on past it. */
const endInset = 12 * 86_400_000;
/** About as many month ticks as fit beside each other at the narrowest width; more months show every second or third. */
const maxTicks = 19;

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);

/** `"2026-11-30"` → `"N"` or `"Nov"`. */
function monthName(day: string, locale: string, month: 'narrow' | 'short'): string {
  return new Intl.DateTimeFormat(locale, { month, timeZone: 'UTC' }).format(dateOf(day));
}

interface Tick {
  readonly time: number;
  readonly day: string;
  /** The year, under the first tick and the first tick of each new year. */
  readonly year: string | null;
}

/** The month ends from the first point's through the last point's month that lie within the points' days. */
function monthEnds(points: readonly ChartPoint[]): string[] {
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined) return [];
  const ends: string[] = [];
  const [year = 0, month = 1] = first.day.split('-').map(Number);
  for (let index = 0; ; index += 1) {
    const end = new Date(Date.UTC(year, month + index, 0)).toISOString().slice(0, 10);
    if (end > last.day) return ends;
    if (end >= first.day) ends.push(end);
  }
}

/** A tick on every month end, or every second or third when more would not fit; the year under the first of each year. */
function monthTicks(points: readonly ChartPoint[]): Tick[] {
  const ends = monthEnds(points);
  const step = Math.ceil(ends.length / maxTicks);
  const shown = ends.filter((_, index) => index % step === 0);
  return shown.map((day, index) => {
    const year = day.slice(0, 4);
    return { time: dateOf(day).getTime(), day, year: index === 0 || shown[index - 1]?.slice(0, 4) !== year ? year : null };
  });
}

interface MonthTickProps {
  readonly x?: number;
  readonly y?: number;
  readonly payload?: { readonly value: number };
  readonly ticks: readonly Tick[];
  /** Today's month, `YYYY-MM`: its tick stands out. */
  readonly current: string;
  readonly locale: string;
}

/**
 * A month's initial below `@3xl`, its abbreviation from `@3xl`, and the year under the first tick of each year;
 * today's month in the foreground colour and heavier.
 */
function MonthTick({ x, y, payload, ticks, current, locale }: MonthTickProps) {
  const tick = ticks.find(({ time }) => time === payload?.value);
  if (x === undefined || y === undefined || tick === undefined) return null;
  return (
    <g transform={`translate(${x},${y})`} className="fill-muted-foreground text-xs">
      <text dy={12} textAnchor="middle" className={cn(tick.day.startsWith(current) && 'fill-foreground font-semibold')}>
        <tspan className="@3xl/card:hidden">{monthName(tick.day, locale, 'narrow')}</tspan>
        <tspan className="hidden @3xl/card:inline">{monthName(tick.day, locale, 'short')}</tspan>
      </text>
      {tick.year === null ? null : (
        <text dy={28} textAnchor="middle" className="tabular-nums">
          {tick.year}
        </text>
      )}
    </g>
  );
}

/** A tag's box: wide enough for "Today" and a long amount. */
const tagWidth = 168;
const tagHeight = 22;

interface TodayMarkerProps {
  readonly cx: number | undefined;
  readonly cy: number | undefined;
  /** "Today" and the amount, or the word alone while amounts are hidden. */
  readonly tag: string;
}

/**
 * Today's dot where the actual and the forecast lines meet, and its tag below and to the right, over the forecast's
 * side (to the left where the plot ends, above the dot near its bottom), so it hides none of the actual line. The tag
 * shows from 42rem of the page's width.
 */
function TodayMarker({ cx, cy, tag }: TodayMarkerProps) {
  const plot = usePlotArea();
  if (cx === undefined || cy === undefined) return null;
  const rightward = plot === undefined || cx + 8 + tagWidth <= plot.x + plot.width;
  const below = plot === undefined || cy + 8 + tagHeight <= plot.y + plot.height;
  return (
    <g>
      <circle data-marker="today" cx={cx} cy={cy} r={5} fill="var(--color-netWorth)" stroke="var(--card)" strokeWidth={2} />
      <foreignObject
        data-marker="today-tag"
        x={rightward ? cx + 8 : cx - tagWidth - 8}
        y={below ? cy + 8 : cy - tagHeight - 8}
        width={tagWidth}
        height={tagHeight}
        className="@max-2xl/card:hidden"
      >
        <div className={cn('flex', rightward ? 'justify-start' : 'justify-end')}>
          <span className="rounded-sm bg-foreground px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-background tabular-nums">
            {tag}
          </span>
        </div>
      </foreignObject>
    </g>
  );
}

type Direction = 'up' | 'down' | 'level';

function directionOf(change: bigint): Direction {
  return change > 0n ? 'up' : change < 0n ? 'down' : 'level';
}

const pastVerbs = { up: 'rose', down: 'fell', level: 'did not change' } as const satisfies Record<Direction, string>;
const forecastVerbs = { up: 'rises', down: 'falls', level: 'stays level' } as const satisfies Record<Direction, string>;

interface FindingProps {
  /** The complete history points before today. */
  readonly past: readonly HistoryBar[];
  readonly forecast: ReadyForecast;
  readonly day: (iso: string) => string;
  readonly month: string;
  /** The amount as shown; `null` while amounts are hidden. */
  readonly amount: (minor: string) => string | null;
}

/**
 * The chart's text alternative: the change from the first complete history point to today, then the figure at the
 * horizon with its likely range. With amounts hidden it keeps the directions only.
 */
function forecastFinding({ past, forecast, day, month, amount }: FindingProps): string {
  const sentences: string[] = [];
  const [first] = past;
  if (first !== undefined) {
    const change = BigInt(forecast.start.netWorthMinor) - BigInt(first.amountMinor);
    const direction = directionOf(change);
    const shown = direction === 'level' ? null : amount((change < 0n ? -change : change).toString());
    sentences.push(`Net worth ${pastVerbs[direction]}${shown === null ? '' : ` ${shown}`} from ${day(first.day)} to today.`);
  }
  const { netWorthMinor, lowMinor, highMinor, changeMinor } = forecast.summary;
  const figure = amount(netWorthMinor);
  sentences.push(
    figure === null
      ? `The forecast ${forecastVerbs[directionOf(BigInt(changeMinor))]} by ${month}.`
      : `The forecast reaches ${figure} in ${month}, within a range of ${amount(lowMinor)} to ${amount(highMinor)}.`,
  );
  return sentences.join(' ');
}

interface NetWorthForecastChartProps {
  /** The net worth history in the forecast's currency. */
  readonly history: readonly HistoryBar[];
  readonly forecast: ReadyForecast;
  /** The chart's height classes, from the summary's size step. */
  readonly heightClassName: string;
}

export function NetWorthForecastChart({ history, forecast, heightClassName }: NetWorthForecastChartProps) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const { currency, today } = forecast;
  const points = forecastChartPoints(history, forecast);
  const past = history.filter(({ day, partial }) => !partial && day < today);
  const ticks = monthTicks(points);
  const todayTime = dateOf(today).getTime();
  const end = points.at(-1);
  const events = points.filter(({ event }) => event === true);
  const horizonMonth = forecast.months.at(-1)?.month ?? today.slice(0, 7);
  const day = (iso: string) => formatDay(iso, locale, today);
  const amount = (minor: string) => shown(minor, currency);
  const label = forecastFinding({
    past,
    forecast,
    day,
    month: formatMonth(horizonMonth, locale, 'long'),
    amount: (minor) => (hidden ? null : amount(minor)),
  });
  const start = forecast.start.netWorthMinor;

  return (
    <div className="flex flex-col gap-3 set-height:grow">
      <div role="img" aria-label={label} className="set-height:flex set-height:grow set-height:flex-col">
        <ChartContainer fill config={config} aria-hidden="true" className={cn('aspect-auto w-full set-height:min-h-40', heightClassName)}>
          <ComposedChart data={points} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            {end === undefined || end.time === todayTime ? null : (
              <ReferenceArea
                data-marker="ahead"
                x1={todayTime}
                x2={end.time + endInset}
                fill="var(--muted)"
                fillOpacity={0.4}
                strokeOpacity={0}
                ifOverflow="hidden"
                zIndex={DefaultZIndexes.grid - 1}
              />
            )}
            <XAxis
              type="number"
              dataKey="time"
              scale="time"
              domain={['dataMin', (last: number) => last + endInset]}
              ticks={ticks.map(({ time }) => time)}
              interval={0}
              axisLine={false}
              tickLine={false}
              height={36}
              tick={<MonthTick ticks={ticks} current={today.slice(0, 7)} locale={locale} />}
            />
            <YAxis
              width={axisWidth}
              domain={['auto', 'auto']}
              axisLine={false}
              tickLine={false}
              tick={hidden ? false : { fill: 'var(--muted-foreground)' }}
              tickFormatter={(value: number) => compactAmount(String(Math.round(value)), currency, locale)}
            />
            <Area
              data-series="range"
              dataKey="range"
              type="linear"
              stroke="none"
              fill="var(--color-netWorth)"
              fillOpacity={0.15}
              isAnimationActive={false}
              activeDot={false}
            />
            <Line
              data-series="forecast"
              dataKey="forecast"
              type="linear"
              stroke="var(--color-netWorth)"
              strokeWidth={2}
              strokeDasharray="5 4"
              dot={false}
              activeDot={false}
              isAnimationActive={false}
            />
            <Line
              data-series="actual"
              dataKey="actual"
              type="linear"
              stroke="var(--color-netWorth)"
              strokeWidth={2}
              dot={false}
              activeDot={false}
              isAnimationActive={false}
            />
            <ReferenceLine data-marker="today" x={todayTime} stroke="var(--foreground)" strokeOpacity={0.35} strokeDasharray="2 3" />
            {events.map((point) =>
              point.forecast === undefined ? null : (
                <ReferenceDot
                  key={point.day}
                  x={point.time}
                  y={point.forecast}
                  r={5}
                  shape={({ cx, cy }) => (
                    <circle data-marker="event" cx={cx} cy={cy} r={5} fill="var(--color-event)" stroke="var(--card)" strokeWidth={2} />
                  )}
                />
              ),
            )}
            {end === undefined || end.forecast === undefined || end.time === todayTime ? null : (
              <ReferenceDot
                x={end.time}
                y={end.forecast}
                r={4}
                shape={({ cx, cy }) => (
                  <circle data-marker="end" cx={cx} cy={cy} r={4} fill="var(--card)" stroke="var(--color-netWorth)" strokeWidth={2} />
                )}
              />
            )}
            <ReferenceDot
              x={todayTime}
              y={Number(start)}
              r={5}
              shape={({ cx, cy }) => <TodayMarker cx={cx} cy={cy} tag={hidden ? 'Today' : `Today ${amount(start)}`} />}
            />
            <ChartTooltip
              cursor={false}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const point = payload?.[0]?.payload as ChartPoint | undefined;
                if (!active || point === undefined) return null;
                return <PointTooltip point={point} past={past} forecast={forecast} day={day} amount={amount} />;
              }}
            />
          </ComposedChart>
        </ChartContainer>
      </div>
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <LegendItem swatch={<span aria-hidden="true" className="h-0.5 w-4 rounded-full bg-chart-1" />}>Actual</LegendItem>
        <LegendItem swatch={<span aria-hidden="true" className="w-4 border-t-2 border-dashed border-chart-1" />}>Forecast</LegendItem>
        <LegendItem swatch={<span aria-hidden="true" className="h-2.5 w-4 rounded-sm bg-chart-1/20" />}>Likely range</LegendItem>
        {events.length === 0 ? null : (
          <LegendItem swatch={<span aria-hidden="true" className="size-2 rounded-full bg-chart-5" />}>Planned event</LegendItem>
        )}
      </ul>
    </div>
  );
}

interface PointTooltipProps {
  readonly point: ChartPoint;
  /** The history points the chart draws before today. */
  readonly past: readonly HistoryBar[];
  readonly forecast: ReadyForecast;
  readonly day: (iso: string) => string;
  readonly amount: (minor: string) => string;
}

/** A point's day and figures, each formatted from the answer's minor-unit string. */
function PointTooltip({ point, past, forecast, day, amount }: PointTooltipProps) {
  const actualMinor = point.day === forecast.today ? forecast.start.netWorthMinor : past.find((bar) => bar.day === point.day)?.amountMinor;
  const ahead = point.day > forecast.today ? forecast.months.find(({ month }) => point.day.startsWith(month)) : undefined;
  return (
    <div className="grid min-w-32 gap-1 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <p className="font-medium">{day(point.day)}</p>
      {actualMinor === undefined ? null : <TooltipRow name="Actual" value={amount(actualMinor)} />}
      {ahead === undefined ? null : (
        <>
          <TooltipRow name="Forecast" value={amount(ahead.netWorthMinor)} />
          <TooltipRow name="Likely range" value={`${amount(ahead.lowMinor)} to ${amount(ahead.highMinor)}`} />
        </>
      )}
    </div>
  );
}

function TooltipRow({ name, value }: { readonly name: string; readonly value: string }) {
  return (
    <p className="flex items-center gap-2">
      <span className="flex-1 text-muted-foreground">{name}</span>
      <span className="font-medium text-foreground tabular-nums">{value}</span>
    </p>
  );
}

function LegendItem({ swatch, children }: { readonly swatch: ReactNode; readonly children: string }) {
  return (
    <li className="flex items-center gap-1.5">
      {swatch}
      {children}
    </li>
  );
}

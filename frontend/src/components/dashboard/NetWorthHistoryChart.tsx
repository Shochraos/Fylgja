import { Bar, BarChart, type BarShapeProps, Rectangle, XAxis, YAxis } from 'recharts';
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import type { HistoryBar } from '@/lib/net-worth-figures';
import { useAmountsHidden, useShownAmount } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

// The net worth at each month end and today, one bar per point: past months
// quiet, today's bar in the chart colour. A point that leaves out
// items without a balance draws as a dashed outline, so a partial sum never
// reads as a real drop. Coordinates are whole minor units
// (`Number(amountMinor)`); every amount shown is formatted from the minor-unit
// string, or masked.

interface HistoryDatum extends HistoryBar {
  readonly value: number;
  /** The last bar: today's net worth. */
  readonly current: boolean;
}

const config = { netWorth: { label: 'Net worth', color: 'var(--chart-1)' } } satisfies ChartConfig;

/** A bar, marked for tests: an outline when its point is partial, else quiet for a past month and full for today. */
function HistoryBarShape({ x, y, width, height, payload }: BarShapeProps) {
  const { partial, current } = payload as HistoryDatum;
  return (
    <g data-bar="" data-partial={partial ? '' : undefined} data-current={current ? '' : undefined}>
      {partial ? (
        <Rectangle
          x={x}
          y={y}
          width={width}
          height={height}
          radius={3}
          // Transparent, not none: the bar's inside still takes the pointer for its tooltip.
          fill="transparent"
          stroke="var(--muted-foreground)"
          strokeWidth={1.5}
          strokeDasharray="3 2"
        />
      ) : (
        <Rectangle
          x={x}
          y={y}
          width={width}
          height={height}
          radius={3}
          fill={current ? 'var(--color-netWorth)' : 'var(--muted-foreground)'}
          fillOpacity={current ? 1 : 0.35}
        />
      )}
    </g>
  );
}

/** `"2026-11-30"` → `"N"`. */
function monthInitial(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'narrow', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
}

type Direction = 'up' | 'down' | 'unchanged';

interface FindingProps {
  readonly bars: readonly HistoryBar[];
  readonly day: (iso: string) => string;
  /** The amount as shown; `null` while amounts are hidden. */
  readonly amount: (minor: string) => string | null;
}

/**
 * The chart's text alternative: the change from the first point that counts
 * every item to the last one, "Net worth history: up €12,537.35 from 31 Mar
 * to 14 Dec." Partial points are left out. With amounts hidden it keeps the
 * direction only.
 */
function historyFinding({ bars, day, amount }: FindingProps): string {
  const complete = bars.filter(({ partial }) => !partial);
  const first = complete[0];
  const last = complete.at(-1);
  if (first === undefined || last === undefined) return 'Net worth history: no month counts every item.';
  if (first === last) {
    const shown = amount(first.amountMinor);
    return shown === null
      ? `Net worth history: one complete month, ${day(first.day)}.`
      : `Net worth history: ${shown} on ${day(first.day)}.`;
  }
  const change = BigInt(last.amountMinor) - BigInt(first.amountMinor);
  const direction: Direction = change > 0n ? 'up' : change < 0n ? 'down' : 'unchanged';
  const span = `from ${day(first.day)} to ${day(last.day)}`;
  if (direction === 'unchanged') return `Net worth history: unchanged ${span}.`;
  const shown = amount((change < 0n ? -change : change).toString());
  return `Net worth history: ${shown === null ? direction : `${direction} ${shown}`} ${span}.`;
}

interface NetWorthHistoryChartProps {
  readonly bars: readonly HistoryBar[];
  readonly currency: string;
  readonly today: string;
  /** The chart's height class, from the card's size step. */
  readonly heightClassName: string;
}

export function NetWorthHistoryChart({ bars, currency, today, heightClassName }: NetWorthHistoryChartProps) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const data: HistoryDatum[] = bars.map((bar, index) => ({ ...bar, value: Number(bar.amountMinor), current: index === bars.length - 1 }));
  const day = (iso: string) => formatDay(iso, locale, today);
  const label = historyFinding({ bars, day, amount: (minor) => (hidden ? null : shown(minor, currency)) });

  return (
    <div role="img" aria-label={label} className="set-height:flex set-height:grow set-height:flex-col">
      <ChartContainer fill config={config} aria-hidden="true" className={cn('aspect-auto w-full set-height:min-h-24', heightClassName)}>
        <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barCategoryGap="20%" accessibilityLayer={false}>
          <XAxis
            dataKey="day"
            tickLine={false}
            axisLine={false}
            tickMargin={6}
            tick={{ fill: 'var(--muted-foreground)' }}
            tickFormatter={(value: string) => monthInitial(value, locale)}
          />
          <YAxis hide domain={[(lowest: number) => Math.min(0, lowest), (highest: number) => Math.max(0, highest)]} />
          <Bar dataKey="value" fill="var(--color-netWorth)" isAnimationActive={false} activeBar={false} shape={HistoryBarShape} />
          <ChartTooltip
            cursor={false}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as HistoryDatum | undefined;
              if (!active || point === undefined) return null;
              return (
                <div className="grid min-w-32 gap-1 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
                  <p className="font-medium">{day(point.day)}</p>
                  <p className="font-medium text-foreground tabular-nums">{shown(point.amountMinor, currency)}</p>
                  {point.partial ? <p className="text-muted-foreground">Not every item counted</p> : null}
                </div>
              );
            }}
          />
        </BarChart>
      </ChartContainer>
    </div>
  );
}

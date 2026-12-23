import type { CSSProperties } from 'react';
import { Cell, Pie, PieChart } from 'recharts';
import { ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { useLocale } from '@/lib/locale';
import { useShownAmount } from '@/lib/shown-amount';
import { shareText } from '@/lib/spending-labels';
import { largestSlice, type SpendingShape } from '@/lib/spending-shape';
import { cn } from '@/lib/utils';
import { sliceConfig, slicePaint, sliceSwatch } from './slice-style';

// Share: the period's spending as a donut with the total in the centre, and a
// legend with each slice's share and amount. Sector sizes are whole minor units
// (`Number(minor)`); every amount shown is formatted from the minor units, or masked.

interface CategoryDonutChartProps {
  readonly shape: SpendingShape;
  /** The period as the headline names it: "from 1 to 18 November". */
  readonly period: string;
  /** The card's size step: the donut's size, unless the card has a set height. */
  readonly step: number;
}

interface SectorDatum {
  readonly index: number;
  readonly label: string;
  readonly value: number;
  readonly minor: string;
  readonly share: number;
}

export function CategoryDonutChart({ shape, period, step }: CategoryDonutChartProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const { slices, currency } = shape;
  const total = shown(shape.totalMinor.toString(), currency);
  const data: SectorDatum[] = slices.map((slice, index) => ({
    index,
    label: slice.label,
    value: Number(slice.minor),
    minor: slice.minor.toString(),
    share: slice.share,
  }));
  const largest = largestSlice(slices);
  const label =
    largest === undefined
      ? `Share of spending ${period}: nothing spent.`
      : `Share of spending ${period}: ${largest.label} is the largest at ${shareText(largest.share, locale)}. Total ${total}.`;

  return (
    <div className="flex flex-col items-center gap-6 set-height:grow @2xl/card:flex-row @2xl/card:gap-10">
      {/* The largest donut is wider than the narrowest card's content and shrinks with it. At a set height the donut is as
          large as fits into the room above the legend or, in a wide card, beside it. */}
      <div
        role="img"
        aria-label={label}
        className={cn(
          'relative shrink-0 set-height:size-auto set-height:min-h-40 set-height:w-full set-height:grow set-height:basis-0 set-height:@2xl/card:w-2/5 set-height:@2xl/card:flex-none set-height:@2xl/card:self-stretch',
          step <= 0 ? 'size-40' : step === 1 ? 'size-52' : 'aspect-square w-full max-w-72',
        )}
      >
        <ChartContainer
          config={sliceConfig(slices)}
          aria-hidden="true"
          className="aspect-square size-full set-height:absolute set-height:inset-0 set-height:aspect-auto"
        >
          <PieChart accessibilityLayer={false}>
            <Pie
              data={data}
              dataKey="value"
              nameKey="label"
              innerRadius="64%"
              outerRadius="100%"
              startAngle={90}
              endAngle={-270}
              stroke="var(--card)"
              strokeWidth={2}
              isAnimationActive={false}
            >
              {slices.map((slice, index) => {
                const { stroke, ...paint } = slicePaint(slice, index);
                return <Cell key={slice.key} {...paint} stroke={stroke ?? 'var(--card)'} />;
              })}
            </Pie>
            <ChartTooltip
              isAnimationActive={false}
              content={({ active, payload }) => {
                const sector = payload?.[0]?.payload as SectorDatum | undefined;
                if (!active || sector === undefined) return null;
                return (
                  <div className="grid min-w-32 gap-1 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
                    <p className="font-medium">{sector.label}</p>
                    <p className="flex justify-between gap-3 tabular-nums">
                      <span className="text-muted-foreground">{shareText(sector.share, locale)}</span>
                      <span className="font-medium text-foreground">{shown(sector.minor, currency)}</span>
                    </p>
                  </div>
                );
              }}
            />
          </PieChart>
        </ChartContainer>
        <div className="donut-ring pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          {/* A six-digit total in euros fits inside the ring at every size; a currency with a longer symbol needs more room. */}
          <span className={cn('donut-total font-semibold tracking-tight tabular-nums', step <= 0 ? 'text-sm' : 'text-xl')}>{total}</span>
          <span className="text-xs text-muted-foreground">spent</span>
        </div>
      </div>
      <ul className="w-full min-w-0 flex-1 gap-x-10 text-sm set-height:flex-none set-height:@2xl/card:flex-1 @2xl/card:max-w-md @5xl/card:max-w-none @5xl/card:columns-2">
        {slices.map((slice) => (
          <li key={slice.key} className="flex break-inside-avoid items-center gap-2.5 py-1.5">
            <span
              aria-hidden="true"
              className={cn('size-2.5 shrink-0 rounded-full', sliceSwatch(slice))}
              style={{ '--category-hue': slice.hue ?? undefined } as CSSProperties}
            />
            <span className="min-w-0 flex-1 wrap-anywhere">{slice.label}</span>
            <span className="text-muted-foreground tabular-nums">{shareText(slice.share, locale)}</span>
            <span className="min-w-20 text-right font-medium tabular-nums">{shown(slice.minor.toString(), currency)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

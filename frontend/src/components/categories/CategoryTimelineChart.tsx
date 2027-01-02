import type { CSSProperties } from 'react';
import { Bar, BarChart, type BarShapeProps, CartesianGrid, Rectangle, XAxis, YAxis } from 'recharts';
import { ChartContainer, ChartTooltip } from '@/components/ui/chart';
import type { Category, MonthlySpending } from '@/lib/category-reads';
import { useLocale } from '@/lib/locale';
import { useShownAmount } from '@/lib/shown-amount';
import type { MonthCoverage } from '@/lib/spending-coverage';
import { monthText, shortMonthText } from '@/lib/spending-labels';
import { largestSlice, type Slice, shapeSpending } from '@/lib/spending-shape';
import { cn } from '@/lib/utils';
import { outlineFits, paintRank, sliceConfig, slicePaint, sliceSwatch } from './slice-style';

// Over time: one stacked column per month, a segment per slice. The categories
// that form Other in the period form Other in every month. A month without any
// synced day draws no column and says "Not synced"; a partly synced month draws
// its column faint and says "Partly synced", so a short or empty column never
// reads as spending little or nothing. Coordinates are whole minor units;
// amounts shown are formatted from the minor units, or masked.

type Series = Pick<Slice, 'key' | 'label' | 'kind' | 'colour'>;

interface MonthColumn {
  readonly month: string;
  readonly totalMinor: bigint;
  readonly minor: ReadonlyMap<string, bigint>;
}

export interface Timeline {
  /** Largest over all months first. */
  readonly series: readonly Series[];
  readonly columns: readonly MonthColumn[];
}

interface TimelineOptions {
  readonly currency: string;
  readonly categories: readonly Category[];
  /** The category IDs that form Other in the period's data. */
  readonly grouped: readonly string[];
}

/** Each month's slices in one currency, with the period's Other applied. */
export function timelineOf(monthly: MonthlySpending, options: TimelineOptions): Timeline {
  const grouped = new Set(options.grouped);
  const series = new Map<string, Series & { sum: bigint }>();
  const columns = monthly.months.map(({ month, totals }) => {
    const { slices } = shapeSpending(totals, { ...options, groupSmallShares: false });
    const minor = new Map<string, bigint>();
    for (const slice of slices) {
      const joined = slice.categoryId !== null && grouped.has(slice.categoryId);
      const drawn: Series = joined ? { key: 'other', label: 'Other', kind: 'other', colour: null } : slice;
      minor.set(drawn.key, (minor.get(drawn.key) ?? 0n) + slice.minor);
      const known = series.get(drawn.key) ?? { ...pick(drawn), sum: 0n };
      known.sum += slice.minor;
      series.set(drawn.key, known);
    }
    return { month, minor, totalMinor: slices.reduce((sum, slice) => sum + slice.minor, 0n) };
  });
  // Largest first, then Other, as in the period's views.
  const rank = (entry: Series) => (entry.kind === 'other' ? 1 : 0);
  const ordered = [...series.values()].sort((a, b) => rank(a) - rank(b) || (a.sum > b.sum ? -1 : a.sum < b.sum ? 1 : 0));
  return { series: ordered.map(pick), columns };
}

function pick({ key, label, kind, colour }: Series): Series {
  return { key, label, kind, colour };
}

interface CategoryTimelineChartProps {
  readonly timeline: Timeline;
  readonly currency: string;
  /** How much of each month (`YYYY-MM`) is synced; a month not listed counts as covered. */
  readonly synced: ReadonlyMap<string, MonthCoverage>;
  /** The chart's height class, from the card's size step. */
  readonly heightClassName: string;
  /** Set where the timeline holds one category alone, whose card names it: the text alternative speaks of it, and the legend goes. */
  readonly category?: string;
}

interface ColumnDatum {
  readonly month: string;
  readonly totalMinor: string;
  readonly synced: MonthCoverage;
  /** What the column draws of each series, in the order of the series. */
  readonly parts: readonly number[];
  /** The sum of `parts`: the column's height. */
  readonly drawn: number;
}

/** The text under a month's name for its coverage; `null` for a covered month. */
const syncNote: Readonly<Record<MonthCoverage, string | null>> = { covered: null, partial: 'Partly synced', none: 'Not synced' };

export function CategoryTimelineChart({ timeline, currency, synced, heightClassName, category }: CategoryTimelineChartProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const { series, columns } = timeline;
  const syncedOf = (month: string): MonthCoverage => synced.get(month) ?? 'covered';
  const data: ColumnDatum[] = columns.map(({ month, minor, totalMinor }) => {
    // A month without any synced day draws no column.
    const parts = series.map((entry) => (syncedOf(month) === 'none' ? 0 : Number(minor.get(entry.key) ?? 0n)));
    return {
      month,
      totalMinor: totalMinor.toString(),
      synced: syncedOf(month),
      parts,
      drawn: parts.reduce((sum, part) => sum + part, 0),
    };
  });
  const partly = columns.filter(({ month }) => syncedOf(month) === 'partial').map(({ month }) => monthName(month, locale));
  // Only drawn months count: a month without any synced day draws nothing.
  const drawn = columns.filter(({ month }) => syncedOf(month) !== 'none');
  const sums = series.map((entry) => drawn.reduce((sum, column) => sum + (column.minor.get(entry.key) ?? 0n), 0n));
  const total = sums.reduce((sum, minor) => sum + minor, 0n);
  const largest = largestSlice(series.map((entry, index) => ({ label: entry.label, minor: sums[index] ?? 0n })));
  const first = columns[0];
  const last = columns.at(-1);
  const span =
    first === undefined || last === undefined ? '' : ` from ${monthText(first.month, locale)} to ${monthText(last.month, locale)}`;
  const subject = category === undefined ? 'Spending' : `${category} spending`;
  const label =
    largest === undefined
      ? `${subject} by month${span}: nothing spent.`
      : category !== undefined
        ? `${subject} by month${span}: total ${shown(total.toString(), currency)}.`
        : `${subject} by month${span}: ${largest.label} is the largest at ${shown(largest.minor.toString(), currency)}. Total ${shown(total.toString(), currency)}.`;
  const partlyNote =
    partly.length === 0
      ? ''
      : ` ${new Intl.ListFormat(locale, { type: 'conjunction' }).format(partly)} ${partly.length === 1 ? 'is' : 'are'} only partly synced.`;
  // A month's total fits under its name in a column of 72 px or more, and only up to six columns.
  const secondLine = (month: string, roomy: boolean): string | null => {
    const note = syncNote[syncedOf(month)];
    if (note !== null) return note;
    const column = columns.find((entry) => entry.month === month);
    return roomy && columns.length <= 6 && column !== undefined ? shown(column.totalMinor.toString(), currency) : null;
  };

  return (
    <div className="flex flex-col gap-4 set-height:grow">
      <div role="img" aria-label={`${label}${partlyNote}`} className="set-height:flex set-height:grow set-height:flex-col">
        <ChartContainer
          fill
          config={sliceConfig(series)}
          aria-hidden="true"
          className={cn('aspect-auto w-full set-height:min-h-40', heightClassName)}
        >
          <BarChart data={data} margin={{ top: 8, right: 0, bottom: 0, left: 0 }} barCategoryGap="28%" accessibilityLayer={false}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="month"
              tickLine={false}
              axisLine={false}
              interval={0}
              height={52}
              tick={({ x, y, payload, width, visibleTicksCount }) => {
                const month = String(payload.value);
                const roomy = Number(width) / Math.max(1, visibleTicksCount) >= 72;
                return <MonthTick x={Number(x)} y={Number(y)} month={month} second={secondLine(month, roomy)} roomy={roomy} />;
              }}
            />
            <YAxis hide />
            <Bar
              dataKey="drawn"
              isAnimationActive={false}
              activeBar={false}
              shape={(props: BarShapeProps) => <Column {...props} series={series} />}
            />
            <ChartTooltip
              cursor={false}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const column = payload?.[0]?.payload as ColumnDatum | undefined;
                if (!active || column === undefined) return null;
                return (
                  <div className="grid min-w-32 gap-1 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
                    <p className="font-medium">{monthText(column.month, locale)}</p>
                    {column.synced === 'none' ? null : (
                      <p className="font-medium text-foreground tabular-nums">{shown(column.totalMinor, currency)}</p>
                    )}
                    {syncNote[column.synced] === null ? null : <p className="text-muted-foreground">{syncNote[column.synced]}</p>}
                  </div>
                );
              }}
            />
          </BarChart>
        </ChartContainer>
      </div>
      {category !== undefined ? null : (
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          {series.map((entry) => (
            <li key={entry.key} className="flex items-center gap-1.5">
              <SeriesDot series={entry} />
              {entry.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** `"2026-06"` → `"June"`. */
function monthName(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

interface ColumnProps extends BarShapeProps {
  readonly series: readonly Series[];
}

/**
 * A month's column: a segment per slice, the first series at the bottom, painted in the order of `paintRank`. Each segment
 * is marked for tests with its month and, in a partly synced month, `data-partial`: there its fill is faint.
 */
function Column({ x, y, width, height, payload, series }: ColumnProps) {
  const { month, synced, parts, drawn } = payload as ColumnDatum;
  if (!(height > 0)) return <g />;
  const partial = synced === 'partial';
  let bottom = y + height;
  const segments = series.flatMap((entry, index) => {
    const thickness = ((parts[index] ?? 0) / drawn) * height;
    if (!(thickness > 0)) return [];
    bottom -= thickness;
    return [{ entry, index, top: bottom, thickness, rank: paintRank(entry.kind, thickness) }];
  });
  return (
    <g>
      {segments
        .sort((a, b) => a.rank - b.rank)
        .map(({ entry, index, top, thickness }) => {
          const paint = slicePaint(entry, index);
          return (
            <g key={entry.key} data-segment="" data-month={month} data-partial={partial ? '' : undefined}>
              <Rectangle
                x={x}
                y={top}
                width={width}
                height={thickness}
                fill={paint.fill}
                fillOpacity={partial ? 0.3 : paint.fillOpacity}
                stroke={outlineFits(thickness) ? (paint.stroke ?? (partial ? paint.fill : 'var(--card)')) : 'none'}
                strokeWidth={paint.strokeWidth ?? (partial ? 1.5 : 1)}
                strokeDasharray={paint.strokeDasharray}
              />
            </g>
          );
        })}
    </g>
  );
}

function SeriesDot({ series }: { readonly series: Series }) {
  return (
    <span
      aria-hidden="true"
      className={cn('size-2 shrink-0 rounded-full', sliceSwatch(series))}
      style={{ '--category-colour': series.colour ?? undefined } as CSSProperties}
    />
  );
}

interface MonthTickProps {
  readonly x: number;
  readonly y: number;
  readonly month: string;
  /** The month's total, "Partly synced" or "Not synced"; `null` for none. */
  readonly second: string | null;
  /** The column is wide enough for the second line on one line. */
  readonly roomy: boolean;
}

/** A month's name and, below it, its total or how much of it is synced; a narrow column breaks the second line into words. */
function MonthTick({ x, y, month, second, roomy }: MonthTickProps) {
  const locale = useLocale();
  const lines = second === null ? [] : roomy ? [second] : second.split(' ');
  return (
    <g transform={`translate(${x},${y})`}>
      <text textAnchor="middle" dy={12} fill="var(--foreground)" fontWeight={500}>
        {shortMonthText(month, locale)}
      </text>
      {lines.length === 0 ? null : (
        <text textAnchor="middle" fill="var(--muted-foreground)">
          {lines.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the words of one fixed line.
            <tspan key={index} x={0} dy={index === 0 ? 27 : 13}>
              {line}
            </tspan>
          ))}
        </text>
      )}
    </g>
  );
}

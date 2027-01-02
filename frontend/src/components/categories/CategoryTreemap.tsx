import { Treemap } from 'recharts';
import { FullText } from '@/components/FullText';
import { ChartContainer } from '@/components/ui/chart';
import { useLocale } from '@/lib/locale';
import { useShownAmount } from '@/lib/shown-amount';
import { shareText } from '@/lib/spending-labels';
import { largestSlice, type Slice, type SpendingShape } from '@/lib/spending-shape';
import { cn } from '@/lib/utils';
import { outlineFits, seriesKey, sliceConfig, tintOpacity } from './slice-style';

// Map: the period's slices as tiles whose area follows the amount. A tile is
// a tint of its colour with an outline (a category's black, the others' `muted-foreground`, Other dashed),
// its name and, where it fits, its share and amount. Tile sizes are
// whole minor units; amounts shown are formatted from the minor units, or masked.

interface CategoryTreemapProps {
  readonly shape: SpendingShape;
  /** "from 1 to 18 November". */
  readonly period: string;
  /** The map's height class, from the card's size step. */
  readonly heightClassName: string;
}

interface TileDatum {
  readonly [key: string]: unknown;
  readonly index: number;
  readonly name: string;
  readonly value: number;
  readonly kind: Slice['kind'];
  readonly minor: string;
  readonly share: number;
}

interface TileProps {
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly depth?: number;
  readonly index?: number;
  readonly name?: string;
  readonly kind?: Slice['kind'];
  readonly minor?: string;
  readonly share?: number;
}

export function CategoryTreemap({ shape, period, heightClassName }: CategoryTreemapProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const { slices, currency } = shape;
  const data: TileDatum[] = slices.map((slice, index) => ({
    index,
    name: slice.label,
    value: Number(slice.minor),
    kind: slice.kind,
    minor: slice.minor.toString(),
    share: slice.share,
  }));
  const largest = largestSlice(slices);
  const total = shown(shape.totalMinor.toString(), currency);
  const label =
    largest === undefined
      ? `Spending by category ${period} as tiles: nothing spent.`
      : `Spending by category ${period} as tiles sized by amount: ${largest.label} is the largest at ${shareText(largest.share, locale)}. Total ${total}.`;

  const tile = ({
    x = 0,
    y = 0,
    width = 0,
    height = 0,
    depth,
    index = 0,
    name = '',
    kind = 'category',
    minor = '0',
    share = 0,
  }: TileProps) => {
    // The root node spans the whole map; only the leaves are drawn.
    if (depth !== 1) return <g />;
    const colour = `var(--color-${seriesKey(index)})`;
    const quiet = kind !== 'category';
    // A tile too small for the gap and an outline shows its colour alone, in full: it has no text either.
    const thin = !outlineFits(Math.min(width, height) - 3);
    const inset = thin ? 0 : 1.5;
    // What fits: the name, then the share, then the amount, each on its own line.
    const named = width >= 44 && height >= 24;
    const shared = width >= 44 && height >= 48;
    const amounted = width >= 64 && height >= 68;
    return (
      <g>
        <rect
          x={x + inset}
          y={y + inset}
          width={Math.max(0, width - 2 * inset)}
          height={Math.max(0, height - 2 * inset)}
          rx={thin ? 0 : 6}
          fill={colour}
          fillOpacity={thin ? 1 : tintOpacity}
          stroke={thin ? 'none' : quiet ? colour : 'var(--category-outline)'}
          strokeOpacity={kind === 'uncategorized' ? 0.55 : 1}
          strokeDasharray={kind === 'other' ? '4 3' : undefined}
        />
        {named ? (
          <foreignObject x={x + inset} y={y + inset} width={Math.max(0, width - 2 * inset)} height={Math.max(0, height - 2 * inset)}>
            <div className="flex size-full min-w-0 flex-col justify-between gap-1 p-2 text-xs text-foreground">
              <FullText className="font-semibold">{name}</FullText>
              {shared ? (
                <span className="flex min-w-0 flex-col tabular-nums">
                  <span className="truncate">{shareText(share, locale)}</span>
                  {amounted ? <span className="truncate text-muted-foreground">{shown(minor, currency)}</span> : null}
                </span>
              ) : null}
            </div>
          </foreignObject>
        ) : null}
      </g>
    );
  };

  return (
    <div role="img" aria-label={label} className="set-height:flex set-height:grow set-height:flex-col">
      <ChartContainer
        fill
        config={sliceConfig(slices)}
        aria-hidden="true"
        className={cn('aspect-auto w-full set-height:min-h-40', heightClassName)}
      >
        <Treemap data={data} dataKey="value" nameKey="name" aspectRatio={4 / 3} isAnimationActive={false} content={tile} />
      </ChartContainer>
    </div>
  );
}

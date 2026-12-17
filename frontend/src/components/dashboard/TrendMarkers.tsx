import { cn } from '@/lib/utils';

// The marks the month trend's chart draws at single points: today's dot and
// tag, the projected low and the next income. Each takes the point's pixel
// position from a Recharts `ReferenceDot` shape. The tags show from 42rem of
// the page's width; below it only today's dot stays. The low and income tags
// sit on the card's colour, so a series line passing behind them stays off
// their text.

/** A tag's box: wide enough for its words and a long amount. */
const tagWidth = 168;
const tagHeight = 22;

interface MarkerProps {
  readonly cx: number | undefined;
  readonly cy: number | undefined;
  /** The tag's text: words and an amount, or the words alone while amounts are hidden. */
  readonly tag: string;
}

/**
 * Today's dot on the balance line and its tag below and to the left of the dot
 * (to the right early in the month, above it near the bottom of the plot).
 */
export function TodayMarker({ cx, cy, tag }: MarkerProps) {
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

/** The projected low: a hollow dot on the dashed line, "Low <amount>" below and to its left (above it near the bottom). */
export function LowMarker({ cx, cy, tag }: MarkerProps) {
  if (cx === undefined || cy === undefined) return null;
  const leftward = cx > tagWidth + 12;
  const below = cy < 140;
  return (
    <g className="@max-2xl/main:hidden">
      <circle data-marker="low" cx={cx} cy={cy} r={4} fill="var(--card)" stroke="var(--color-balance)" strokeWidth={2} />
      <foreignObject
        data-marker="low-tag"
        x={leftward ? cx - tagWidth - 4 : cx + 4}
        y={below ? cy + 6 : cy - tagHeight - 6}
        width={tagWidth}
        height={tagHeight}
      >
        <div className={cn('flex', leftward ? 'justify-end' : 'justify-start')}>
          <span className="rounded-sm bg-card px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">{tag}</span>
        </div>
      </foreignObject>
    </g>
  );
}

/** The next income: "<name> +<amount>" beside the step it lifts the dashed line by, to its left where there is room. */
export function IncomeMarker({ cx, cy, tag }: MarkerProps) {
  if (cx === undefined || cy === undefined) return null;
  const leftward = cx > tagWidth + 12;
  return (
    <foreignObject
      data-marker="income"
      x={leftward ? cx - tagWidth - 6 : cx + 6}
      y={Math.max(0, leftward ? cy - tagHeight / 2 : cy - tagHeight - 4)}
      width={tagWidth}
      height={tagHeight}
      className="@max-2xl/main:hidden"
    >
      <div className={cn('flex', leftward ? 'justify-end' : 'justify-start')}>
        <span className="rounded-sm bg-card px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">{tag}</span>
      </div>
    </foreignObject>
  );
}

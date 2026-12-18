import { FlagIcon, TriangleAlertIcon } from 'lucide-react';
import { changeTone } from '@/components/dashboard/change-tone';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { type TileScale, tileLine, tileLineHeight } from '@/lib/forecast-tile-line';
import { formatMonthName } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

// One month of the forecast as a button: the month, a flag for planned
// events, the month's cash as a stepped line, the net worth at its end, the
// change in the month and its lowest cash, warned when below the threshold.

export type ForecastMonth = ReadyForecast['months'][number];

interface ForecastMonthTileProps {
  readonly figures: ForecastMonth;
  readonly currency: string;
  /** The scale every tile's line shares. */
  readonly scale: TileScale;
  /** The calendar shows this month. */
  readonly pressed: boolean;
  readonly onSelect: () => void;
}

export function ForecastMonthTile({ figures, currency, scale, pressed, onSelect }: ForecastMonthTileProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const signed = useShownChange();
  const line = tileLine(figures, scale);
  const { plannedEvents } = figures;

  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onSelect}
      className="flex h-full w-full flex-col items-start gap-1 rounded-lg border bg-card p-3 text-left text-sm shadow-xs transition duration-150 outline-none hover:border-ring focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-98 aria-pressed:border-primary aria-pressed:bg-accent/50 aria-pressed:ring-1 aria-pressed:ring-primary"
    >
      <span className="flex w-full items-center gap-1.5">
        <span className="font-semibold">{formatMonthName(figures.month, locale, 'short')}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{figures.month.slice(0, 4)}</span>
        {plannedEvents > 0 ? (
          <span className="ml-auto flex items-center text-chart-5">
            <FlagIcon aria-hidden="true" strokeWidth={2} className="size-3.5" />
            <span className="sr-only">{plannedEvents === 1 ? '1 planned event' : `${plannedEvents} planned events`}</span>
          </span>
        ) : null}
      </span>
      <svg viewBox={`0 0 ${line.width} ${tileLineHeight}`} preserveAspectRatio="none" className="h-8 w-full" aria-hidden="true">
        <path d={line.path} className="fill-none stroke-chart-1" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="font-semibold tabular-nums">{shown(figures.netWorthMinor, currency)}</span>
      <span className={cn('text-xs tabular-nums', changeTone(figures.changeMinor))}>{signed(figures.changeMinor, currency)}</span>
      {figures.belowWarning ? (
        <span className="flex items-center gap-1 text-xs font-medium text-warning-foreground tabular-nums">
          <TriangleAlertIcon aria-hidden="true" strokeWidth={2} className="size-3" />
          {/* One text for screen readers: a hidden clause beside the visible one would be read after a pause. */}
          <span aria-hidden="true">Low {shown(figures.cashLow.amountMinor, currency)}</span>
          <span className="sr-only">Low {shown(figures.cashLow.amountMinor, currency)}, below your warning</span>
        </span>
      ) : (
        <span className="text-xs text-muted-foreground tabular-nums">Low {shown(figures.cashLow.amountMinor, currency)}</span>
      )}
    </button>
  );
}

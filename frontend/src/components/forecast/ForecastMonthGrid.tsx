import { useId, useMemo } from 'react';
import { GridCard } from '@/components/layout/GridCard';
import { CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { shortMonthCount } from '@/lib/card-layout/card-steps';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { tileScale } from '@/lib/forecast-tile-line';
import { ForecastMonthTile } from './ForecastMonthTile';

// The forecast month by month: one tile per listed month, the current one
// first. Picking a tile sets the month the calendar shows. The small size step
// shows the current month and the next five.

interface ForecastMonthGridProps {
  readonly forecast: ReadyForecast;
  /** The month the calendar shows, `YYYY-MM`. */
  readonly selected: string;
  readonly onSelect: (month: string) => void;
  /** The card's size step: 0 shows six months, 1 every month of the horizon. */
  readonly step: number;
}

export function ForecastMonthGrid({ forecast, selected, onSelect, step }: ForecastMonthGridProps) {
  const headingId = useId();
  const months = useMemo(() => (step > 0 ? forecast.months : forecast.months.slice(0, shortMonthCount)), [forecast.months, step]);
  // One scale for the months shown, so the sparklines use the tiles' full height.
  const scale = useMemo(() => tileScale(months), [months]);

  return (
    <GridCard
      labelledBy={headingId}
      header={
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Month by month
          </h2>
          <CardDescription>
            Net worth at each month end, the change in that month and the lowest cash balance. Pick a month to see its days.
          </CardDescription>
        </CardHeader>
      }
    >
      <CardContent>
        <ol className="grid grid-cols-2 gap-3 @xl/card:grid-cols-3 @3xl/card:grid-cols-4 @5xl/card:grid-cols-6">
          {months.map((figures) => (
            <li key={figures.month}>
              <ForecastMonthTile
                figures={figures}
                currency={forecast.currency}
                scale={scale}
                pressed={figures.month === selected}
                onSelect={() => onSelect(figures.month)}
              />
            </li>
          ))}
        </ol>
      </CardContent>
    </GridCard>
  );
}

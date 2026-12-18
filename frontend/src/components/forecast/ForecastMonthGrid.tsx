import { useId, useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { tileScale } from '@/lib/forecast-tile-line';
import { ForecastMonthTile } from './ForecastMonthTile';

// The forecast month by month: one tile per listed month, the current one
// first. Picking a tile sets the month the calendar shows.

interface ForecastMonthGridProps {
  readonly forecast: ReadyForecast;
  /** The month the calendar shows, `YYYY-MM`. */
  readonly selected: string;
  readonly onSelect: (month: string) => void;
}

export function ForecastMonthGrid({ forecast, selected, onSelect }: ForecastMonthGridProps) {
  const headingId = useId();
  const scale = useMemo(() => tileScale(forecast.months), [forecast.months]);

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Month by month
          </h2>
          <CardDescription>
            Net worth at each month end, the change in that month and the lowest cash balance. Pick a month to see its days.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid grid-cols-2 gap-3 @xl/main:grid-cols-3 @3xl/main:grid-cols-4 @5xl/main:grid-cols-6">
            {forecast.months.map((figures) => (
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
      </Card>
    </section>
  );
}

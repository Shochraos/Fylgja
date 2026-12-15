import { isWeekend } from '@/lib/month-trend';
import { cn } from '@/lib/utils';

// The month trend's x axis: one cell per day under the chart's columns. Its
// left inset is the chart's y-axis width (`trendAxisWidth` in
// BalanceTrendChart.tsx, 56 px = `ml-14`), so each cell sits under its day.

const columns: Readonly<Record<number, string>> = {
  28: 'grid-cols-28',
  29: 'grid-cols-29',
  30: 'grid-cols-30',
  31: 'grid-cols-31',
};

/** Days labelled at every width; below 42rem of `main` the others go. */
const alwaysLabelled = new Set([1, 5, 10, 15, 20, 25, 30]);

interface DayRulerProps {
  /** Every day of the month, `YYYY-MM-DD`. */
  readonly days: readonly string[];
  /** Today when it lies in this month. */
  readonly today: string | null;
}

export function DayRuler({ days, today }: DayRulerProps) {
  return (
    <ol
      aria-hidden="true"
      className={cn('ml-14 grid border-t border-border text-xs text-muted-foreground tabular-nums', columns[days.length] ?? 'grid-cols-31')}
    >
      {days.map((day) => {
        const number = Number(day.slice(8));
        const isToday = day === today;
        return (
          <li
            key={day}
            {...(isToday ? { 'aria-current': 'date' as const } : {})}
            className={cn(
              'flex h-7 min-w-0 items-center justify-center border-l border-border first:border-l-0',
              isToday ? 'bg-primary/15 font-semibold text-foreground' : isWeekend(day) ? 'bg-muted/60' : null,
            )}
          >
            <span className={alwaysLabelled.has(number) ? undefined : '@max-2xl/main:hidden'}>{number}</span>
          </li>
        );
      })}
    </ol>
  );
}

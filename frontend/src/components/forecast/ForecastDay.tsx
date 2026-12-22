import { TriangleAlertIcon } from 'lucide-react';
import { chipRoom, fitEntries } from '@/lib/calendar-entries';
import { formatDayMonth } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { DayEntryMarks } from './DayEntryMarks';
import { type CalendarDay, entryKinds, entryName } from './forecast-kinds';

// One day of the forecast calendar. A day of the month is a button over its
// whole cell: its number, from `@3xl` its balance (booked) or projected cash,
// and its entries as chips or dots. Its name is one sentence with the same
// facts, which also names each entry's kind. Days of the neighbour months say
// that they lie outside.

const cell = 'flex min-h-16 flex-col items-start gap-1.5 p-1.5 @3xl/card:min-h-28 @3xl/card:p-2';

interface ForecastDayProps {
  /** The day with the entries the calendar's switch lets through. */
  readonly day: CalendarDay;
  /** Today, whose number stands in a filled pill. */
  readonly today: boolean;
  /** The month's lowest cash falls on this day. */
  readonly lowest: boolean;
  /** What the sentence says of a booked day without entries. */
  readonly noEntries: string;
  readonly currency: string;
  /** The user opened this day. */
  readonly open: boolean;
  readonly onOpen: (day: string) => void;
}

export function ForecastDay({ day, today, lowest, noEntries, currency, open, onOpen }: ForecastDayProps) {
  const shown = useShownAmount();
  const { booked, cashMinor, entries } = day;
  const sentence = useDaySentence({ day, lowest, noEntries, currency });

  return (
    <li className={lowest ? 'bg-warning-subtle' : 'bg-card'}>
      <button
        type="button"
        aria-current={today ? 'date' : undefined}
        data-open={open || undefined}
        onClick={() => onOpen(day.day)}
        className={cn(
          cell,
          'h-full w-full text-left transition-colors duration-150 focus-visible:-outline-offset-2',
          lowest ? 'hover:bg-warning/10 data-open:bg-warning/10' : 'hover:bg-muted/60 data-open:bg-muted/60',
        )}
      >
        <span className="sr-only">{sentence}</span>
        <span aria-hidden="true" className="flex h-5 w-full items-center justify-between gap-1 text-xs tabular-nums">
          <span className="flex items-center gap-1 font-medium">
            <span
              className={cn(today && 'flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-primary-foreground')}
            >
              {Number(day.day.slice(8))}
            </span>
            {lowest ? <TriangleAlertIcon strokeWidth={2} className="size-3 text-warning-foreground" /> : null}
          </span>
          {cashMinor === null ? null : (
            <span
              className={cn(
                'hidden min-w-0 truncate @3xl/card:inline',
                lowest ? 'font-medium text-warning-foreground' : booked ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {shown(cashMinor, currency)}
            </span>
          )}
        </span>
        <DayEntryMarks entries={entries} booked={booked} currency={currency} />
      </button>
    </li>
  );
}

/** The day's date, the entries its chips name with their kinds, its balance or projected cash, and whether it is the lowest. */
function useDaySentence({ day, lowest, noEntries, currency }: Pick<ForecastDayProps, 'day' | 'lowest' | 'noEntries' | 'currency'>): string {
  const locale = useLocale();
  const shown = useShownAmount();
  const signed = useShownChange();
  const { booked, cashMinor, entries } = day;
  const named = fitEntries(entries, chipRoom);
  const spoken = named.shown.map((entry) => `${entryName(entry)}, ${entryKinds[entry.kind].label} ${signed(entry.amountMinor, currency)}`);
  if (named.more > 0) spoken.push(`and ${named.more} more`);
  const listed = entries.length > 0 ? spoken.join(', ') : booked ? noEntries : 'no scheduled payments';
  const cash = cashMinor === null ? 'No balance for this day' : `${booked ? 'Balance' : 'Projected cash'} ${shown(cashMinor, currency)}`;
  return `${formatDayMonth(day.day, locale)}: ${listed}. ${cash}.${lowest ? ' Lowest cash balance of the month.' : ''}`;
}

/** A day of the month before or after, filling the first or last week. */
export function OutsideDay({ day }: { readonly day: string }) {
  const locale = useLocale();
  return (
    <li className={cn(cell, 'bg-muted text-muted-foreground')}>
      <span className="sr-only">{formatDayMonth(day, locale)}, outside this month</span>
      <span aria-hidden="true" className="flex h-5 items-center text-xs tabular-nums">
        {Number(day.slice(8))}
      </span>
    </li>
  );
}

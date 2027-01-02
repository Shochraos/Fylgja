import { FullText } from '@/components/FullText';
import { chipRoom, dotRoom, fitEntries } from '@/lib/calendar-entries';
import { keyedEntries } from '@/lib/forecast-entry-keys';
import { useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { chipLook, dotLook, entryName, type ForecastEntry, KindIcon } from './forecast-kinds';

// A day's entries in its calendar cell: from `@3xl` chips with the name (and
// from `@5xl` the amount), below it dots. What does not fit is counted. Hidden
// from screen readers, which hear the day's sentence.

interface DayEntryMarksProps {
  readonly entries: readonly ForecastEntry[];
  /** A day up to today, whose entries are filled. */
  readonly booked: boolean;
  readonly currency: string;
}

export function DayEntryMarks({ entries, booked, currency }: DayEntryMarksProps) {
  const signed = useShownChange();
  const chips = fitEntries(entries, chipRoom);
  const dots = fitEntries(entries, dotRoom);
  if (entries.length === 0) return null;

  return (
    <>
      <span aria-hidden="true" className="hidden w-full flex-col gap-1 text-xs @3xl/card:flex">
        {keyedEntries(chips.shown).map(({ key, entry }) => (
          <span
            key={key}
            data-slot="day-chip"
            className={cn('flex min-w-0 items-center gap-1 rounded-sm px-1.5 py-px', chipLook(entry.kind, booked))}
          >
            <KindIcon kind={entry.kind} className="size-3" />
            <FullText className="flex-1">{entryName(entry)}</FullText>
            <span className="hidden shrink-0 tabular-nums @5xl/card:inline">{signed(entry.amountMinor, currency)}</span>
          </span>
        ))}
        {chips.more > 0 ? <span className="px-1.5 py-0.5 font-medium tabular-nums">+{chips.more} more</span> : null}
      </span>
      <span aria-hidden="true" className="flex flex-wrap items-center gap-1 @3xl/card:hidden">
        {keyedEntries(dots.shown).map(({ key, entry }) => (
          <span key={key} data-slot="day-dot" className={dotLook(entry.kind, booked)} />
        ))}
        {dots.more > 0 ? <span className="text-xs leading-none font-medium tabular-nums">+{dots.more}</span> : null}
      </span>
    </>
  );
}

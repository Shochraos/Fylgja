import { TriangleAlertIcon } from 'lucide-react';
import { keyedEntries } from '@/lib/forecast-entry-keys';
import { formatDayMonth } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { entryKinds, type ForecastEntry, KindIcon } from './forecast-kinds';

// One day of the forecast calendar. A projected day shows its number, from
// `@3xl` its end-of-day cash and its entries as chips (dots below `@3xl`, the
// amount from `@5xl`); screen readers get one sentence instead, which names
// each entry's kind, because the chips' icons are hidden from them. Days on and
// before today carry only their number, and days of the neighbour months say
// that they lie outside.

const cell = 'flex min-h-14 flex-col gap-1.5 p-1.5 @3xl/card:min-h-28 @3xl/card:p-2';

interface ForecastDayProps {
  /** `YYYY-MM-DD`. */
  readonly day: string;
  /** The projected cash at the end of the day; `null` on and before today. */
  readonly cashMinor: string | null;
  readonly entries: readonly ForecastEntry[];
  /** The month's lowest cash falls on this day. */
  readonly lowest: boolean;
  readonly currency: string;
}

export function ForecastDay({ day, cashMinor, entries, lowest, currency }: ForecastDayProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const signed = useShownChange();
  const number = Number(day.slice(8));

  if (cashMinor === null) {
    return (
      <li className={cn(cell, 'bg-card')}>
        <span className="sr-only">{formatDayMonth(day, locale)}</span>
        <span aria-hidden="true" className="text-xs text-muted-foreground tabular-nums">
          {number}
        </span>
      </li>
    );
  }

  const spoken =
    entries.length === 0
      ? 'no scheduled payments'
      : entries.map((entry) => `${entry.name}, ${entryKinds[entry.kind].label} ${signed(entry.amountMinor, currency)}`).join(', ');
  const sentence = `${formatDayMonth(day, locale)}: ${spoken}. Projected cash ${shown(cashMinor, currency)}.${lowest ? ' Lowest cash balance of the month.' : ''}`;
  const keyed = keyedEntries(entries);

  return (
    <li className={cn(cell, lowest ? 'bg-warning-subtle' : 'bg-card')}>
      <span className="sr-only">{sentence}</span>
      <div aria-hidden="true" className="flex items-baseline justify-between gap-1">
        <span className="flex items-center gap-1 text-xs font-medium tabular-nums">
          {number}
          {lowest ? <TriangleAlertIcon aria-hidden="true" strokeWidth={2} className="size-3 text-warning-foreground" /> : null}
        </span>
        <span
          className={cn(
            'hidden min-w-0 truncate text-xs tabular-nums @3xl/card:inline',
            lowest ? 'font-medium text-warning-foreground' : 'text-muted-foreground',
          )}
        >
          {shown(cashMinor, currency)}
        </span>
      </div>
      {entries.length === 0 ? null : (
        <>
          <ul aria-hidden="true" className="hidden flex-col gap-1 text-xs @3xl/card:flex">
            {keyed.map(({ key, entry }) => (
              <li key={key} className={cn('flex min-w-0 items-center gap-1 rounded-sm px-1.5 py-0.5', entryKinds[entry.kind].chip)}>
                <KindIcon kind={entry.kind} className="size-3" />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                <span className="hidden shrink-0 tabular-nums @5xl/card:inline">{signed(entry.amountMinor, currency)}</span>
              </li>
            ))}
          </ul>
          <div aria-hidden="true" className="flex flex-wrap gap-1 @3xl/card:hidden">
            {keyed.map(({ key, entry }) => (
              <span key={key} className={cn('size-1.5 rounded-full', entryKinds[entry.kind].dot)} />
            ))}
          </div>
        </>
      )}
    </li>
  );
}

/** A day of the month before or after, filling the first or last week. */
export function OutsideDay({ day }: { readonly day: string }) {
  const locale = useLocale();
  return (
    <li className={cn(cell, 'bg-muted text-muted-foreground')}>
      <span className="sr-only">{formatDayMonth(day, locale)}, outside this month</span>
      <span aria-hidden="true" className="text-xs tabular-nums">
        {Number(day.slice(8))}
      </span>
    </li>
  );
}

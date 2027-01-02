import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { FullText } from '@/components/FullText';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { keyedEntries } from '@/lib/forecast-entry-keys';
import { formatMonthName, formatWeekday } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { type CalendarDay, entryKinds, entryName, type ForecastEntry, KindIcon } from './forecast-kinds';

// The calendar's entries as a list below `@5xl`, where the chips are too
// narrow for their amounts, and on every width at the calendar's small size
// step: the day, the name, the balance or the projected cash at the end of the
// day, the signed amount and the kind's icon. A long list starts with its
// first rows and a button for the rest.

const firstRows = 20;

interface ForecastAgendaProps {
  /** `YYYY-MM`. */
  readonly month: string;
  /** The month's days with the entries the calendar's switch lets through. */
  readonly days: readonly CalendarDay[];
  readonly currency: string;
  /** Shown on every width, in place of the day grid; otherwise only below `@5xl`, beside it. */
  readonly alone: boolean;
}

export function ForecastAgenda({ month, days, currency, alone }: ForecastAgendaProps) {
  const headingId = useId();
  const locale = useLocale();
  const list = useRef<HTMLUListElement>(null);
  const [whole, setWhole] = useState(false);
  const name = formatMonthName(month, locale, 'long');
  const rows = days.flatMap((day) => keyedEntries(day.entries).map((keyed) => ({ ...keyed, day })));
  const shownRows = whole ? rows : rows.slice(0, firstRows);

  /** Shows every row and moves the focus from the button, which goes, to the first new row. */
  function showWhole() {
    flushSync(() => setWhole(true));
    const added = list.current?.children[firstRows];
    if (added instanceof HTMLElement) added.focus();
  }

  return (
    <div className={alone ? undefined : '@5xl/card:hidden'}>
      <h3 id={headingId} className="mb-1 text-sm font-semibold">
        Entries in {name}
      </h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No entries in {name}</p>
      ) : (
        <ul ref={list} aria-labelledby={headingId} className="-mx-2 flex flex-col">
          {shownRows.map(({ key, entry, day }) => (
            <AgendaRow key={key} entry={entry} day={day} currency={currency} />
          ))}
        </ul>
      )}
      {shownRows.length < rows.length ? (
        <Button type="button" variant="outline" size="sm" className="mt-2" onClick={showWhole}>
          Show all {rows.length} entries
        </Button>
      ) : null}
    </div>
  );
}

interface AgendaRowProps {
  readonly entry: ForecastEntry;
  /** The entry's day, for the balance or the projected cash at its end. */
  readonly day: CalendarDay;
  readonly currency: string;
}

function AgendaRow({ entry, day: { booked, cashMinor }, currency }: AgendaRowProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const signed = useShownChange();
  const rises = BigInt(entry.amountMinor) > 0n;

  return (
    <li tabIndex={-1} className="rounded-lg focus-visible:-outline-offset-2">
      <Item size="dense">
        <ItemMedia className="w-12">
          <time dateTime={entry.day} className="flex flex-col items-center text-xs text-muted-foreground">
            <span>{formatWeekday(entry.day, locale)}</span>
            <span className="text-sm font-semibold text-foreground tabular-nums">{Number(entry.day.slice(8))}</span>
          </time>
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            <FullText>{entryName(entry)}</FullText>
          </ItemTitle>
          {cashMinor === null ? null : (
            <ItemDescription>
              {booked ? 'Balance' : 'Cash after'}: {shown(cashMinor, currency)}
            </ItemDescription>
          )}
        </ItemContent>
        <ItemActions>
          {/* The tone keeps the direction while amounts are hidden, as on the other cards. */}
          <span className="flex items-center gap-1.5">
            <KindIcon kind={entry.kind} className={cn('size-4', entryKinds[entry.kind].tone)} />
            <span className={cn('font-medium tabular-nums', rises && 'text-positive')}>{signed(entry.amountMinor, currency)}</span>
          </span>
        </ItemActions>
      </Item>
    </li>
  );
}

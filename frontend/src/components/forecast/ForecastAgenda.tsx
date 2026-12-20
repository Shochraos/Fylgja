import { useId } from 'react';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { keyedEntries } from '@/lib/forecast-entry-keys';
import { formatMonthName, formatWeekday } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { entryKinds, type ForecastEntry, KindIcon } from './forecast-kinds';

// The calendar's entries as a list below `@5xl`, where the chips are too
// narrow for their amounts, and on every width at the calendar's small size
// step: the day, the name, the cash after the day, the signed amount and the
// kind's icon.

interface AgendaDay {
  readonly day: string;
  readonly cashMinor: string | null;
  readonly entries: readonly ForecastEntry[];
}

interface ForecastAgendaProps {
  /** `YYYY-MM`. */
  readonly month: string;
  readonly days: readonly AgendaDay[];
  readonly currency: string;
  /** Shown on every width, in place of the day grid; otherwise only below `@5xl`, beside it. */
  readonly alone: boolean;
}

export function ForecastAgenda({ month, days, currency, alone }: ForecastAgendaProps) {
  const headingId = useId();
  const locale = useLocale();
  const name = formatMonthName(month, locale, 'long');
  const rows = days.flatMap(({ cashMinor, entries }) =>
    cashMinor === null ? [] : keyedEntries(entries).map((keyed) => ({ ...keyed, cashMinor })),
  );

  return (
    <div className={alone ? undefined : '@5xl/card:hidden'}>
      <h3 id={headingId} className="mb-1 text-sm font-semibold">
        Scheduled in {name}
      </h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing scheduled in {name}</p>
      ) : (
        <ul aria-labelledby={headingId} className="-mx-2 flex flex-col">
          {rows.map(({ key, entry, cashMinor }) => (
            <AgendaRow key={key} entry={entry} cashMinor={cashMinor} currency={currency} />
          ))}
        </ul>
      )}
    </div>
  );
}

interface AgendaRowProps {
  readonly entry: ForecastEntry;
  /** The projected cash at the end of the entry's day. */
  readonly cashMinor: string;
  readonly currency: string;
}

function AgendaRow({ entry, cashMinor, currency }: AgendaRowProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const signed = useShownChange();
  const rises = BigInt(entry.amountMinor) > 0n;

  return (
    <li>
      <Item size="dense">
        <ItemMedia className="w-12">
          <time dateTime={entry.day} className="flex flex-col items-center text-xs text-muted-foreground">
            <span>{formatWeekday(entry.day, locale)}</span>
            <span className="text-sm font-semibold text-foreground tabular-nums">{Number(entry.day.slice(8))}</span>
          </time>
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{entry.name}</ItemTitle>
          <ItemDescription>Cash after: {shown(cashMinor, currency)}</ItemDescription>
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

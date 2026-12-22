import { Fragment, type ReactNode, useId } from 'react';
import { Badge } from '@/components/ui/badge';
import { CardContent } from '@/components/ui/card';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { todayInBerlin } from '@/lib/berlin-day';
import type { Categories, RecentTransactions } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

// A card's list of the newest entries: booked and pending together in the
// order the API answers, each with its day, its account where the card shows
// several, and a booking's category. Without entries it says whether the
// accounts were never read or have nothing yet.

type Entry = RecentTransactions['transactions'][number];

interface TransactionEntriesProps {
  readonly entries: readonly Entry[];
  /** The user's categories; `null` leaves a booking's category out, where the card says what all rows have. */
  readonly categories: Categories | null;
  /** Whether any account the list reads was ever read completely: an empty list then has no entries yet. */
  readonly synced: boolean;
  /** Whether each row names its account; a card of one account leaves it out. */
  readonly showAccount?: boolean;
}

export function TransactionEntries({ entries, categories, synced, showAccount = true }: TransactionEntriesProps) {
  if (entries.length === 0) {
    return (
      <CardContent>
        <p className="text-sm text-muted-foreground">{synced ? 'No transactions yet.' : 'Not synced yet.'}</p>
      </CardContent>
    );
  }
  const names = categories === null ? null : new Map(categories.categories.map(({ id, name }) => [id, name]));
  return (
    <ul className="flex flex-col px-2">
      {entries.map((entry) => (
        <EntryRow key={entryKey(entry)} entry={entry} names={names} showAccount={showAccount} />
      ))}
    </ul>
  );
}

function entryKey(entry: Entry): string {
  return entry.kind === 'booked' ? entry.id : `pending-${entry.account.id}-${entry.position}`;
}

/** The date a row shows: a pending entry without a booking date shows its value date. */
function dayOf(entry: Entry): string | null {
  return entry.bookingDate ?? entry.valueDate;
}

/**
 * The parts of a row's second line: its day, its account (`null` to leave it out) and, for a booking,
 * its category or the warning that it has none.
 */
function metaParts(day: string | null, account: string | null, category: string | null | undefined): { key: string; node: ReactNode }[] {
  return [
    ...(day === null ? [] : [{ key: 'day', node: day }]),
    ...(account === null ? [] : [{ key: 'account', node: account }]),
    ...(category === undefined
      ? []
      : [{ key: 'category', node: category === null ? <span className="text-warning-foreground">No category</span> : category }]),
  ];
}

interface EntryRowProps {
  readonly entry: Entry;
  readonly names: ReadonlyMap<string, string> | null;
  readonly showAccount: boolean;
}

function EntryRow({ entry, names, showAccount }: EntryRowProps) {
  const titleId = useId();
  const locale = useLocale();
  const signed = useShownChange();
  const today = todayInBerlin();
  const day = dayOf(entry);
  const rises = BigInt(entry.amountMinor) > 0n;
  const amount = signed(entry.amountMinor, entry.currency);
  // Pending entries cannot carry a category, so their line names none.
  const category =
    entry.kind === 'booked' && names !== null ? (entry.categoryId === null ? null : (names.get(entry.categoryId) ?? null)) : undefined;
  const parts = metaParts(day === null ? null : formatDay(day, locale, today), showAccount ? entry.account.displayName : null, category);

  return (
    <li aria-labelledby={titleId}>
      <Item size="sm">
        <ItemContent>
          <div className="flex min-w-0 items-center gap-2">
            <ItemTitle id={titleId} className="min-w-0">
              {entry.description ?? 'No description'}
            </ItemTitle>
            {entry.kind === 'pending' ? (
              <Badge variant="outline" className="shrink-0">
                Pending
              </Badge>
            ) : null}
          </div>
          <ItemDescription>
            {/* The line wraps only between parts, and a no-break space keeps each dot with the part before it. */}
            {parts.map(({ key, node }, index) => (
              <Fragment key={key}>
                {index === 0 ? null : '\u00a0· '}
                <span className="whitespace-nowrap">{node}</span>
              </Fragment>
            ))}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          {/* The tone keeps the direction while amounts are hidden, as on the other cards. */}
          <span className={cn('font-medium tabular-nums', rises && 'text-positive')}>{amount}</span>
        </ItemActions>
      </Item>
    </li>
  );
}

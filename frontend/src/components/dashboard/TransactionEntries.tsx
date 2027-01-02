import { Fragment, type ReactNode, useId } from 'react';
import { FullText } from '@/components/FullText';
import { Badge } from '@/components/ui/badge';
import { CardContent } from '@/components/ui/card';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { todayInBerlin } from '@/lib/berlin-day';
import type { Categories, RecentTransactions } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

// A list of entries: booked and pending together in the order the API answers,
// each with its day, its account where the list covers several, and a booking's
// category. A card without entries says whether the accounts were never read or
// have nothing yet.

type Entry = RecentTransactions['transactions'][number];

interface TransactionEntriesProps {
  readonly entries: readonly Entry[];
  /** The user's categories; `null` leaves a booking's category out, where the card says what all rows have. */
  readonly categories: Categories | null;
  /** Whether any account the list reads was ever read completely: an empty list then has no entries yet. */
  readonly synced: boolean;
  /** Whether each row names its account; a list of one account leaves it out. */
  readonly showAccount?: boolean;
  /** Whether each row names its day; a list of one day leaves it out. */
  readonly showDay?: boolean;
  /** Titles of booked rows by booking ID, for a list beside entries named otherwise; a row without one takes its description. */
  readonly titles?: ReadonlyMap<string, string>;
  /** Whether long text wraps in full; otherwise a title takes one line and the line below it two. */
  readonly wrapText?: boolean;
  /** What stands below a row's text, such as a suggested category; `null` for nothing. */
  readonly below?: (entry: Entry) => ReactNode;
  /** Classes of the list, for a place whose padding differs from a card's. */
  readonly className?: string;
}

export function TransactionEntries({
  entries,
  categories,
  synced,
  showAccount = true,
  showDay = true,
  titles,
  wrapText = false,
  below,
  className,
}: TransactionEntriesProps) {
  if (entries.length === 0) {
    return (
      <CardContent>
        <p className="text-sm text-muted-foreground">{synced ? 'No transactions yet.' : 'Not synced yet.'}</p>
      </CardContent>
    );
  }
  const names = categories === null ? null : new Map(categories.categories.map(({ id, name }) => [id, name]));
  return (
    <ul className={cn('flex flex-col px-2', className)}>
      {entries.map((entry) => (
        <EntryRow
          key={entryKey(entry)}
          entry={entry}
          title={entry.kind === 'booked' ? titles?.get(entry.id) : undefined}
          names={names}
          showAccount={showAccount}
          showDay={showDay}
          wrapText={wrapText}
          below={below?.(entry) ?? null}
        />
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
  /** The row's title in place of the description, which then stands at the end of the second line when it differs. */
  readonly title: string | undefined;
  readonly names: ReadonlyMap<string, string> | null;
  readonly showAccount: boolean;
  readonly showDay: boolean;
  readonly wrapText: boolean;
  readonly below: ReactNode;
}

function EntryRow({ entry, title, names, showAccount, showDay, wrapText, below }: EntryRowProps) {
  const titleId = useId();
  const locale = useLocale();
  const signed = useShownChange();
  const today = todayInBerlin();
  const day = showDay ? dayOf(entry) : null;
  const rises = BigInt(entry.amountMinor) > 0n;
  const amount = signed(entry.amountMinor, entry.currency);
  // Pending entries cannot carry a category, so their line names none.
  const category =
    entry.kind === 'booked' && names !== null ? (entry.categoryId === null ? null : (names.get(entry.categoryId) ?? null)) : undefined;
  const parts = metaParts(day === null ? null : formatDay(day, locale, today), showAccount ? entry.account.displayName : null, category);
  const ownDescription = title === undefined || title === entry.description ? null : entry.description;
  const name = title ?? entry.description ?? 'No description';
  const details = (
    <>
      {/* The line wraps only between parts, and a no-break space keeps each dot with the part before it. */}
      {parts.map(({ key, node }, index) => (
        <Fragment key={key}>
          {index === 0 ? null : '\u00a0· '}
          <span className="whitespace-nowrap">{node}</span>
        </Fragment>
      ))}
      {/* Bank text can be long and without spaces, so it wraps anywhere. */}
      {ownDescription === null ? null : (
        <span className="wrap-anywhere">
          {parts.length === 0 ? null : '\u00a0· '}
          {ownDescription}
        </span>
      )}
    </>
  );

  return (
    <li aria-labelledby={titleId}>
      <Item size="sm">
        <ItemContent>
          <div className="flex min-w-0 items-center gap-2">
            <ItemTitle id={titleId} className={cn('min-w-0', wrapText && 'overflow-visible wrap-anywhere whitespace-normal')}>
              {wrapText ? name : <FullText>{name}</FullText>}
            </ItemTitle>
            {entry.kind === 'pending' ? (
              <Badge variant="outline" className="shrink-0">
                Pending
              </Badge>
            ) : null}
          </div>
          {parts.length === 0 && ownDescription === null ? null : (
            <ItemDescription clamp={false}>{wrapText ? details : <FullText lines={2}>{details}</FullText>}</ItemDescription>
          )}
          {below === null ? null : <div className="mt-1 flex">{below}</div>}
        </ItemContent>
        <ItemActions>
          {/* The tone keeps the direction while amounts are hidden, as on the other cards. */}
          <span className={cn('font-medium tabular-nums', rises && 'text-positive')}>{amount}</span>
        </ItemActions>
      </Item>
    </li>
  );
}

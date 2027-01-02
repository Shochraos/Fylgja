import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { FullText } from '@/components/FullText';
import { GoalPicker } from '@/components/goals/GoalPicker';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { BookedEntry, Category, TransactionEntry, TransactionSort } from '@/lib/category-reads';
import { formatDay } from '@/lib/format';
import { type GoalTagging, goalsFor } from '@/lib/goal-tagging';
import { useLocale } from '@/lib/locale';
import { useShownChange } from '@/lib/shown-amount';
import { dayOf, descriptionOf, entryKey } from '@/lib/transaction-entry';
import { cn } from '@/lib/utils';
import { CategoryCell } from './CategoryCell';

// The transactions table: checkbox, date (the one sortable column), description
// with a meta line, category and amount. Below 42rem of content width the date
// and category columns hide and their content moves into the description cell,
// so the table keeps its table semantics at every width. Pending entries carry
// an outline "Pending" badge and offer neither a checkbox nor a category
// (ruling 13). A click on a row opens its details, as its description does for
// the keyboard. `CategoryCell` holds what a booked row shows of its category. While the
// user has an active goal that takes bookings, a goal column stands beside it.

/** Whether `row` holds a part of the text the user has selected. */
function holdsSelection(row: Element): boolean {
  const selection = getSelection();
  return selection !== null && !selection.isCollapsed && selection.containsNode(row, true);
}

interface TransactionsTableProps {
  readonly entries: readonly TransactionEntry[];
  readonly categories: readonly Category[];
  /** What the screen reader caption names: the account, the period and the order. */
  readonly caption: string;
  readonly sort: TransactionSort;
  readonly onSort: (sort: TransactionSort) => void;
  /** Whether the meta line names each entry's account ("All accounts"). */
  readonly showAccount: boolean;
  /** The booking IDs ticked on this page. */
  readonly selected: ReadonlySet<string>;
  readonly onSelect: (selected: ReadonlySet<string>) => void;
  /** A category picked for a booked row; `null` removes its category. */
  readonly onPick: (entry: BookedEntry, category: Category | null) => void;
  /** A category to create from the search text and give the row. */
  readonly onCreate: (entry: BookedEntry, name: string) => void;
  /** Makes a booked row's automatic category the user's own. */
  readonly onConfirm: (entry: BookedEntry) => void;
  /** Opens the entry's details. */
  readonly onOpen: (entry: TransactionEntry) => void;
  /** Whether a write on the booking's category runs. */
  readonly saving: (booking: string) => boolean;
  /** `null` leaves the goals out. */
  readonly tagging: GoalTagging | null;
  /** Focuses the row's category picker, after its goal control went away. */
  readonly onFocusRow: (booking: string) => void;
  readonly compact: boolean;
  readonly today: string;
  /** An answer for older parameters is still showing while the new one loads. */
  readonly stale: boolean;
}

export function TransactionsTable({
  entries,
  categories,
  caption,
  sort,
  onSort,
  showAccount,
  selected,
  onSelect,
  onPick,
  onCreate,
  onConfirm,
  onOpen,
  saving,
  tagging,
  onFocusRow,
  compact,
  today,
  stale,
}: TransactionsTableProps) {
  const booked = entries.flatMap((entry) => (entry.kind === 'booked' ? [entry.id] : []));
  const ticked = booked.filter((id) => selected.has(id)).length;
  const all = booked.length > 0 && ticked === booked.length;
  const SortIcon = sort === 'newest' ? ChevronDownIcon : ChevronUpIcon;

  return (
    <Table data-density={compact ? 'compact' : undefined} aria-busy={stale || undefined}>
      <TableCaption className="sr-only">{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead className="w-px">
            {booked.length === 0 ? null : (
              <Checkbox
                aria-label="Select all transactions on this page"
                checked={all ? true : ticked > 0 ? 'indeterminate' : false}
                onCheckedChange={() => onSelect(all ? new Set() : new Set(booked))}
              />
            )}
          </TableHead>
          <TableHead aria-sort={sort === 'newest' ? 'descending' : 'ascending'} className="hidden @2xl/card:table-cell">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-sm font-medium hover:text-foreground"
              onClick={() => onSort(sort === 'newest' ? 'oldest' : 'newest')}
            >
              Date
              <SortIcon aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            </button>
          </TableHead>
          <TableHead>Description</TableHead>
          <TableHead className="hidden @2xl/card:table-cell">Category</TableHead>
          {tagging === null ? null : <TableHead className="hidden @2xl/card:table-cell">Goal</TableHead>}
          <TableHead>
            <span className="block text-right">Amount</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map((entry) => (
          <EntryRow
            key={entryKey(entry)}
            entry={entry}
            categories={categories}
            onPick={onPick}
            onCreate={onCreate}
            onConfirm={onConfirm}
            onOpen={onOpen}
            saving={saving}
            tagging={tagging}
            onFocusRow={onFocusRow}
            showAccount={showAccount}
            selected={entry.kind === 'booked' && selected.has(entry.id)}
            onSelect={(on) => {
              if (entry.kind !== 'booked') return;
              const next = new Set(selected);
              if (on) next.add(entry.id);
              else next.delete(entry.id);
              onSelect(next);
            }}
            today={today}
          />
        ))}
      </TableBody>
    </Table>
  );
}

interface EntryRowProps {
  readonly entry: TransactionEntry;
  readonly categories: readonly Category[];
  readonly onPick: (entry: BookedEntry, category: Category | null) => void;
  readonly onCreate: (entry: BookedEntry, name: string) => void;
  readonly onConfirm: (entry: BookedEntry) => void;
  readonly onOpen: (entry: TransactionEntry) => void;
  readonly saving: (booking: string) => boolean;
  readonly tagging: GoalTagging | null;
  readonly onFocusRow: (booking: string) => void;
  readonly showAccount: boolean;
  readonly selected: boolean;
  readonly onSelect: (selected: boolean) => void;
  readonly today: string;
}

function EntryRow({
  entry,
  categories,
  onPick,
  onCreate,
  onConfirm,
  onOpen,
  saving,
  tagging,
  onFocusRow,
  showAccount,
  selected,
  onSelect,
  today,
}: EntryRowProps) {
  const locale = useLocale();
  const signed = useShownChange();
  const day = dayOf(entry);
  const date = day === null ? null : formatDay(day, locale, today);
  const description = descriptionOf(entry);
  const pending = entry.kind === 'pending';
  const rises = BigInt(entry.amountMinor) > 0n;
  const row = date === null ? description : `${description}, ${date}`;
  // Pending entries take no category (ruling 13) and no goal. The controls show in one of two places, by width.
  const categoryCell =
    entry.kind === 'pending' ? null : (
      <CategoryCell
        entry={entry}
        row={row}
        categories={categories}
        busy={saving(entry.id)}
        onPick={(picked) => onPick(entry, picked)}
        onCreate={(name) => onCreate(entry, name)}
        onConfirm={() => onConfirm(entry)}
      />
    );
  const goalPicker =
    entry.kind === 'pending' || tagging === null ? null : (
      <GoalPicker
        row={row}
        goal={tagging.goalOf(entry)}
        goals={goalsFor(tagging.goals, [entry])}
        onPick={(goal) => void tagging.tag([entry], goal)}
        onGone={() => onFocusRow(entry.id)}
      />
    );

  return (
    <TableRow
      data-state={selected ? 'selected' : undefined}
      className="cursor-pointer"
      onClick={({ target, currentTarget }) => {
        // React also hands on the clicks in a picker that the row opened, which stands elsewhere in the page.
        if (!(target instanceof Element) || !currentTarget.contains(target)) return;
        if (target.closest('button') !== null || holdsSelection(currentTarget)) return;
        onOpen(entry);
      }}
    >
      <TableCell className="w-px">
        {pending ? null : (
          <Checkbox aria-label={`Select ${row}`} checked={selected} onCheckedChange={(checked) => onSelect(checked === true)} />
        )}
      </TableCell>
      <TableCell className="hidden w-px @2xl/card:table-cell">
        <span className="whitespace-nowrap text-muted-foreground tabular-nums">{date}</span>
      </TableCell>
      <TableCell className="w-full max-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            data-details={entryKey(entry)}
            aria-haspopup="dialog"
            className="min-w-0 cursor-pointer rounded-sm text-left"
            onClick={() => onOpen(entry)}
          >
            <FullText className="font-medium">{description}</FullText>
          </button>
          {pending ? (
            <Badge variant="outline" className="shrink-0">
              Pending
            </Badge>
          ) : null}
        </div>
        <MetaLine date={date} account={showAccount ? entry.account.displayName : null} />
        {categoryCell === null ? null : (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 @2xl/card:hidden">
            {categoryCell}
            {goalPicker}
          </div>
        )}
      </TableCell>
      <TableCell className="hidden w-px @2xl/card:table-cell">
        {/* The badge and Confirm stand below the picker until the row has room for them, which takes more beside the goals. */}
        <div
          className={cn(
            'flex flex-col items-start gap-1.5',
            tagging === null ? '@3xl/card:flex-row @3xl/card:items-center' : '@4xl/card:flex-row @4xl/card:items-center',
          )}
        >
          {categoryCell}
        </div>
      </TableCell>
      {tagging === null ? null : <TableCell className="hidden w-px @2xl/card:table-cell">{goalPicker}</TableCell>}
      <TableCell className="w-px align-top @2xl/card:align-middle">
        {/* The tone keeps the direction while amounts are hidden, as on the other cards. */}
        <span className={cn('block text-right font-medium whitespace-nowrap tabular-nums', rises && 'text-positive')}>
          {signed(entry.amountMinor, entry.currency)}
        </span>
      </TableCell>
    </TableRow>
  );
}

/** The second line: the date below 42rem, and the account while every account is listed. */
function MetaLine({ date, account }: { readonly date: string | null; readonly account: string | null }) {
  if (date === null && account === null) return null;
  return (
    <FullText className="text-xs text-muted-foreground">
      {date === null ? null : (
        <span className="tabular-nums @2xl/card:hidden">
          {date}
          {account === null ? null : ' · '}
        </span>
      )}
      {account}
    </FullText>
  );
}

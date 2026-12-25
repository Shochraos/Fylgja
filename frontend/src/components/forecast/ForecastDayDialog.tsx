import { TransactionEntries } from '@/components/dashboard/TransactionEntries';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type CalendarEntriesMode, transactionsInMode } from '@/lib/calendar-entries';
import { useCategories } from '@/lib/dashboard-reads';
import { useDayTransactions } from '@/lib/day-transactions';
import { keyedEntries } from '@/lib/forecast-entry-keys';
import { formatWeekdayDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { type CalendarDay, entryKinds, entryName, type ForecastEntry, KindIcon } from './forecast-kinds';

// One day of the forecast calendar in full, as far as the calendar's switch lets
// it through. Up to today: the balance, the transactions of the forecast's cash
// accounts, read while the dialog is open and named as in the calendar, and
// the planned events. After today: the projected balance, its likely range
// where the model gives one, and what is scheduled.
// Only the entries scroll, so the day, its balance and Close stay in view, and
// long bank text wraps in full.

/** What a day up to today says without transactions to list. */
const noTransactions: Readonly<Record<CalendarEntriesMode, { readonly today: string; readonly past: string }>> = {
  recurring: { today: 'No recurring transactions for today yet.', past: 'No recurring transactions on this day.' },
  all: { today: 'No transactions for today yet.', past: 'No transactions on this day.' },
};

interface ForecastDayDialogProps {
  /** The day with the entries the calendar's switch lets through. */
  readonly day: CalendarDay;
  /** `YYYY-MM-DD`. */
  readonly today: string;
  readonly currency: string;
  /** The cash accounts the forecast reads. */
  readonly accounts: readonly string[];
  /** The calendar's switch. */
  readonly mode: CalendarEntriesMode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function ForecastDayDialog({ day, today, currency, accounts, mode, open, onOpenChange }: ForecastDayDialogProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const { booked, cashMinor, range, entries } = day;
  const isToday = day.day === today;
  const words = !booked ? 'Projected balance' : isToday ? 'Balance today' : 'Balance at the end of the day';
  // Today has a balance whether or not the bank was read today.
  const nothingBooked = isToday ? noTransactions[mode].today : cashMinor === null ? null : noTransactions[mode].past;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex flex-col overflow-hidden sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="mr-8">{formatWeekdayDay(day.day, locale, today)}</DialogTitle>
          <DialogDescription>
            {cashMinor === null ? (
              'No balance for this day.'
            ) : (
              <>
                <span className="block">
                  {words} <span className="font-medium text-foreground tabular-nums">{shown(cashMinor, currency)}</span>
                </span>
                {range === null ? null : (
                  <span className="block tabular-nums">
                    Likely between {shown(range.lowMinor, currency)} and {shown(range.highMinor, currency)}
                  </span>
                )}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <section
          aria-label="Entries"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the entries hold nothing focusable, so without the focus the keyboard could not scroll them.
          tabIndex={0}
          className="-mx-4 -mt-2 -mb-4 min-h-0 overflow-y-auto rounded-b-xl px-4 pt-2 pb-4 focus-visible:-outline-offset-2"
        >
          {booked ? (
            <>
              <DayTransactions day={day.day} entries={entries} accounts={accounts} mode={mode} nothingBooked={nothingBooked} />
              <EntryRows label="Planned events" entries={entries.filter(({ kind }) => kind === 'planned')} currency={currency} />
            </>
          ) : entries.length === 0 ? (
            <p className="text-muted-foreground">Nothing scheduled</p>
          ) : (
            <EntryRows label="Scheduled" entries={entries} currency={currency} />
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

interface DayTransactionsProps {
  readonly day: string;
  /** The day's calendar entries, whose names title the transactions. */
  readonly entries: readonly ForecastEntry[];
  readonly accounts: readonly string[];
  readonly mode: CalendarEntriesMode;
  /** What a day without transactions says; `null` when its balance is unknown, as nothing then tells that the accounts were read. */
  readonly nothingBooked: string | null;
}

/** The transactions of a day up to today: under All every one, today's with the pending ones. */
function DayTransactions({ day, entries, accounts, mode, nothingBooked }: DayTransactionsProps) {
  const transactions = useDayTransactions(day, accounts);
  const categories = useCategories();

  if (transactions.data !== undefined && categories.data !== undefined) {
    const listed = transactionsInMode(transactions.data, entries, mode);
    if (listed.length === 0) return nothingBooked === null ? null : <p className="text-muted-foreground">{nothingBooked}</p>;
    return (
      <TransactionEntries
        entries={listed}
        categories={categories.data}
        synced
        showAccount={accounts.length > 1}
        showDay={false}
        wrapText
        titles={new Map(entries.flatMap(({ sourceId, name }) => (name === '' ? [] : [[sourceId, name] as const])))}
        className="-mx-3 px-0"
      />
    );
  }
  if (transactions.isError || categories.isError) {
    return (
      <ErrorAlert
        title="Transactions could not be loaded"
        message={messageFor(reasonOf(transactions.error ?? categories.error))}
        onRetry={() => {
          if (transactions.isError) void transactions.refetch();
          if (categories.isError) void categories.refetch();
        }}
      />
    );
  }
  return (
    <div role="status" aria-busy="true" aria-label="Transactions, loading" className="flex flex-col gap-3">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  );
}

interface EntryRowsProps {
  /** The list's name for assistive technology. */
  readonly label: string;
  readonly entries: readonly ForecastEntry[];
  readonly currency: string;
}

/** Entries of the forecast, each with its kind; nothing without entries. */
function EntryRows({ label, entries, currency }: EntryRowsProps) {
  const signed = useShownChange();
  if (entries.length === 0) return null;
  return (
    <ul aria-label={label} className="-mx-3 flex flex-col">
      {keyedEntries(entries).map(({ key, entry }) => (
        <li key={key}>
          <Item size="sm">
            <ItemContent>
              <ItemTitle className="overflow-visible wrap-anywhere whitespace-normal">{entryName(entry)}</ItemTitle>
              <ItemDescription>{entryKinds[entry.kind].label}</ItemDescription>
            </ItemContent>
            <ItemActions>
              {/* The tone keeps the direction while amounts are hidden, as on the other cards. */}
              <span className="flex items-center gap-1.5">
                <KindIcon kind={entry.kind} labelled={false} className={cn('size-4', entryKinds[entry.kind].tone)} />
                <span className={cn('font-medium tabular-nums', BigInt(entry.amountMinor) > 0n && 'text-positive')}>
                  {signed(entry.amountMinor, currency)}
                </span>
              </span>
            </ItemActions>
          </Item>
        </li>
      ))}
    </ul>
  );
}

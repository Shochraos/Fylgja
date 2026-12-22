import { TransactionEntries } from '@/components/dashboard/TransactionEntries';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useCategories } from '@/lib/dashboard-reads';
import { useDayTransactions } from '@/lib/day-transactions';
import { keyedEntries } from '@/lib/forecast-entry-keys';
import { formatWeekdayDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { type CalendarDay, entryKinds, entryName, type ForecastEntry, KindIcon } from './forecast-kinds';

// One day of the forecast calendar in full, whatever the calendar's switch
// shows. Up to today: the balance, every transaction of the forecast's cash
// accounts, read while the dialog is open and named as in the calendar, and
// the planned events. After today: the projected balance and what is scheduled.

interface ForecastDayDialogProps {
  /** The day with all its entries. */
  readonly day: CalendarDay;
  /** `YYYY-MM-DD`. */
  readonly today: string;
  readonly currency: string;
  /** The cash accounts the forecast reads. */
  readonly accounts: readonly string[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function ForecastDayDialog({ day, today, currency, accounts, open, onOpenChange }: ForecastDayDialogProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const { booked, cashMinor, entries } = day;
  const words = !booked ? 'Projected balance' : day.day === today ? 'Balance today' : 'Balance at the end of the day';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="mr-8">{formatWeekdayDay(day.day, locale, today)}</DialogTitle>
          <DialogDescription>
            {cashMinor === null ? (
              'No balance for this day.'
            ) : (
              <>
                {words} <span className="font-medium text-foreground tabular-nums">{shown(cashMinor, currency)}</span>
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {booked ? (
          <div>
            <DayTransactions day={day.day} entries={entries} accounts={accounts} balanceKnown={cashMinor !== null} />
            <EntryRows label="Planned events" entries={entries.filter(({ kind }) => kind === 'planned')} currency={currency} />
          </div>
        ) : entries.length === 0 ? (
          <p className="text-muted-foreground">Nothing scheduled</p>
        ) : (
          <EntryRows label="Scheduled" entries={entries} currency={currency} />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface DayTransactionsProps {
  readonly day: string;
  /** The day's calendar entries, whose names title the transactions. */
  readonly entries: readonly ForecastEntry[];
  readonly accounts: readonly string[];
  /** The accounts were read for this day: an empty list then means that nothing happened. */
  readonly balanceKnown: boolean;
}

/** Every transaction of a day up to today; today's include the pending ones. */
function DayTransactions({ day, entries, accounts, balanceKnown }: DayTransactionsProps) {
  const transactions = useDayTransactions(day, accounts);
  const categories = useCategories();

  if (transactions.data !== undefined && categories.data !== undefined) {
    if (transactions.data.length === 0) return balanceKnown ? <p className="text-muted-foreground">No transactions on this day.</p> : null;
    return (
      <TransactionEntries
        entries={transactions.data}
        categories={categories.data}
        synced
        showAccount={accounts.length > 1}
        showDay={false}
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
              <ItemTitle>{entryName(entry)}</ItemTitle>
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

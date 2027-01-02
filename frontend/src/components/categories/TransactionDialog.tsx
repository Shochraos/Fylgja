import { type ReactNode, type RefObject, useRef } from 'react';
import { GoalPicker } from '@/components/goals/GoalPicker';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useEscapeByFocus } from '@/hooks/use-escape-by-focus';
import type { BookedEntry, Category, TransactionEntry } from '@/lib/category-reads';
import { formatDay, formatFullDay } from '@/lib/format';
import { type GoalTagging, goalsFor } from '@/lib/goal-tagging';
import { useLocale } from '@/lib/locale';
import { useShownChange } from '@/lib/shown-amount';
import { dayOf, descriptionOf } from '@/lib/transaction-entry';
import { cn } from '@/lib/utils';
import { CategoryCell } from './CategoryCell';

// One transaction in full: what the bank sent of it and, for a booked one, its
// category and its goal with the controls of the table. Not modal: a modal
// dialog takes the toast and its Undo away from the keyboard and from screen
// readers, and locks the scrolling with a style element, which the page's
// policy refuses. The backdrop keeps the pointer off the page, and Tab goes
// round inside the dialog.

interface TransactionDialogProps {
  readonly entry: TransactionEntry;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly categories: readonly Category[];
  readonly today: string;
  /** A write on the entry's category runs. */
  readonly busy: boolean;
  /** A category, or `null` for Remove category. */
  readonly onPick: (entry: BookedEntry, category: Category | null) => void;
  readonly onCreate: (entry: BookedEntry, name: string) => void;
  readonly onConfirm: (entry: BookedEntry) => void;
  /** `null` leaves the goal out. */
  readonly tagging: GoalTagging | null;
  /** The goal control went away, and the focus with it. */
  readonly onGoalGone: () => void;
  /** The title, which takes the focus when no control of the dialog can. */
  readonly title: RefObject<HTMLHeadingElement | null>;
  /** Gives the focus back to the page. */
  readonly onClosed: () => void;
}

export function TransactionDialog({
  entry,
  open,
  onOpenChange,
  categories,
  today,
  busy,
  onPick,
  onCreate,
  onConfirm,
  tagging,
  onGoalGone,
  title,
  onClosed,
}: TransactionDialogProps) {
  const content = useRef<HTMLDivElement>(null);
  useEscapeByFocus(open, content, () => onOpenChange(false));
  const locale = useLocale();
  const signed = useShownChange();
  const day = dayOf(entry);
  const row = day === null ? descriptionOf(entry) : `${descriptionOf(entry)}, ${formatDay(day, locale, today)}`;
  const goal = entry.kind === 'booked' ? tagging?.goalOf(entry) : undefined;
  const goals = entry.kind === 'booked' && tagging !== null ? goalsFor(tagging.goals, [entry]) : [];
  const dateOf = (date: string | null) => (date === null ? null : formatFullDay(date, locale));

  return (
    <Dialog modal={false} open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop open={open} />
      <DialogContent
        ref={content}
        aria-describedby={undefined}
        className="flex flex-col overflow-hidden overscroll-contain sm:max-w-md"
        // Only a press outside or Escape closes it, not a focus that the page moves.
        onFocusOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        {/* All of it scrolls beside Close, because the description alone can be longer than a phone's screen. */}
        <section
          aria-label="Details"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a pending entry holds nothing focusable, so without the focus the keyboard could not scroll it.
          tabIndex={0}
          className="-my-4 -ml-4 mr-6 flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain py-4 pl-4 focus-visible:-outline-offset-2"
        >
          <div className="flex flex-col items-start gap-2">
            <DialogTitle ref={title} tabIndex={-1} className="max-w-full wrap-anywhere">
              {descriptionOf(entry)}
            </DialogTitle>
            {entry.kind === 'pending' ? <Badge variant="outline">Pending</Badge> : null}
          </div>
          <dl className="grid grid-cols-3 items-baseline gap-x-3 gap-y-3">
            <Detail label="Amount">
              <span className={cn('font-medium tabular-nums', BigInt(entry.amountMinor) > 0n && 'text-positive')}>
                {signed(entry.amountMinor, entry.currency)}
              </span>
            </Detail>
            <Detail label="Counterparty">{entry.counterparty}</Detail>
            <Detail label="Account">{entry.account.displayName}</Detail>
            <Detail label="Booking date">{dateOf(entry.bookingDate)}</Detail>
            <Detail label="Value date">{dateOf(entry.valueDate)}</Detail>
            <Detail label="Bank reference">{entry.bankReference}</Detail>
            {entry.kind === 'pending' ? null : (
              <Detail label="Category">
                <span className="flex flex-wrap items-center gap-1.5">
                  <CategoryCell
                    entry={entry}
                    row={row}
                    categories={categories}
                    busy={busy}
                    onPick={(category) => onPick(entry, category)}
                    onCreate={(name) => onCreate(entry, name)}
                    onConfirm={() => onConfirm(entry)}
                  />
                </span>
              </Detail>
            )}
            {entry.kind === 'pending' || tagging === null || (goal === undefined && goals.length === 0) ? null : (
              <Detail label="Goal">
                <GoalPicker
                  row={row}
                  goal={goal}
                  goals={goals}
                  onPick={(picked) => void tagging.tag([entry], picked)}
                  onGone={onGoalGone}
                />
              </Detail>
            )}
          </dl>
        </section>
      </DialogContent>
    </Dialog>
  );
}

/** One labelled line; nothing for what the bank did not send. */
function Detail({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  if (children === null) return null;
  return (
    <div className="col-span-3 grid grid-cols-subgrid items-baseline">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="col-span-2 min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

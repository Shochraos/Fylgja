import { useLayoutEffect, useRef, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { pageCount, TransactionsPager } from '@/components/categories/TransactionsPager';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { type FailureReason, reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { countedMinor } from '@/lib/goal-figures';
import { useGoalMatch, useRequestGoalMatch } from '@/lib/goal-match';
import { type Goal, type GoalBooking, goalBookingsPerPage, useGoalBookings } from '@/lib/goal-reads';
import { useTagBookings } from '@/lib/goal-writes';
import { GoalBookingRow, type TagAction } from './GoalBookingRow';

// The bookings tagged to one goal, a page at a time. Automatic tags can be
// confirmed, every tag can be removed, and more bookings can be searched for.
// An archived goal takes no tags, so its bookings are only listed.

interface GoalBookingsDialogProps {
  readonly goal: Goal;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function GoalBookingsDialog({ goal, open, onOpenChange }: GoalBookingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl" aria-describedby={undefined}>
        <GoalBookings goal={goal} />
      </DialogContent>
    </Dialog>
  );
}

/** The row whose button was pressed, to find the focus a place once that button is gone. */
interface Pressed {
  readonly id: string;
  readonly index: number;
  readonly page: number;
}

/** Whether the focused element went away: the focus is then on the page or on the dialog itself. */
function focusDropped(): boolean {
  const focused = document.activeElement;
  return focused === null || focused === document.body || focused.getAttribute('role') === 'dialog';
}

function GoalBookings({ goal }: { readonly goal: Goal }) {
  const [page, setPage] = useState(1);
  const bookings = useGoalBookings(goal.id, page);
  const tag = useTagBookings();
  const searching = useSearch(goal);
  const title = useRef<HTMLHeadingElement>(null);
  const removeButtons = useRef(new Map<string, HTMLButtonElement>());
  const pressed = useRef<Pressed | null>(null);
  const { data } = bookings;

  // Removing the last page's only row leaves a page less; the previous answer still shows while the new page loads.
  const pages = data === undefined ? 1 : pageCount(data.total, goalBookingsPerPage);
  if (data !== undefined && !bookings.isPlaceholderData && page > pages) setPage(pages);

  // Confirm goes once its tag is confirmed, and a removed row goes with both buttons: the focus moves to Remove of the
  // same row, else of the row that took its place, else of the last row, else to the title.
  useLayoutEffect(() => {
    const from = pressed.current;
    if (from === null || data === undefined || !focusDropped()) return;
    const rows = data.bookings;
    if (rows.length === 0 && data.total > 0) return;
    pressed.current = null;
    const after = from.page === page ? Math.min(from.index, rows.length - 1) : rows.length - 1;
    const row = rows.find(({ id }) => id === from.id) ?? rows[after];
    const button = row === undefined ? undefined : removeButtons.current.get(row.id);
    (button ?? title.current)?.focus();
  }, [data, page]);

  const change = (booking: GoalBooking, index: number, action: TagAction) => {
    searching.forget();
    pressed.current = { id: booking.id, index, page };
    tag.mutate({ bookings: [booking.id], goalId: action === 'confirm' ? goal.id : null });
  };
  const running = (booking: GoalBooking): TagAction | null => {
    if (!tag.isPending || !tag.variables.bookings.includes(booking.id)) return null;
    return tag.variables.goalId === null ? 'remove' : 'confirm';
  };
  const holdRemove = (id: string) => (button: HTMLButtonElement | null) => {
    if (button === null) removeButtons.current.delete(id);
    else removeButtons.current.set(id, button);
  };
  const failed = tag.error === null ? searching.failure : reasonOf(tag.error);

  const list = () => {
    if (data === undefined && bookings.isError) {
      return (
        <ErrorAlert
          title="Bookings could not be loaded"
          message={messageFor(reasonOf(bookings.error))}
          onRetry={() => void bookings.refetch()}
        />
      );
    }
    if (data === undefined || (data.bookings.length === 0 && data.total > 0)) return <BookingsSkeleton />;
    if (data.total === 0) return <p className="text-sm text-muted-foreground">No bookings tagged yet</p>;
    return (
      <>
        <ul aria-label="Tagged bookings" className="-mx-2 flex flex-col divide-y">
          {data.bookings.map((booking, index) => (
            <GoalBookingRow
              key={booking.id}
              booking={booking}
              countedMinor={countedMinor(goal, booking)}
              onAction={goal.archived ? null : (action) => change(booking, index, action)}
              busy={tag.isPending}
              running={running(booking)}
              removeRef={holdRemove(booking.id)}
            />
          ))}
        </ul>
        {pages === 1 ? null : (
          <TransactionsPager page={page} size={goalBookingsPerPage} total={data.total} shown={data.bookings.length} onPage={setPage} />
        )}
      </>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle ref={title} tabIndex={-1} className="mr-8 wrap-anywhere">
          Bookings of {goal.name}
        </DialogTitle>
      </DialogHeader>
      {goal.archived ? null : (
        <FindMatches
          known={goal.automatic === 'active'}
          busy={tag.isPending || searching.running}
          running={searching.running}
          found={searching.found}
          onFind={() => {
            tag.reset();
            searching.start();
          }}
        />
      )}
      {failed === null ? null : <FailureAlert message={messageFor(failed)} />}
      {list()}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button">Done</Button>
        </DialogClose>
      </DialogFooter>
    </div>
  );
}

interface Search {
  readonly running: boolean;
  /** How many bookings the search tagged; `undefined` before its end, after a failure and once forgotten. */
  readonly found: number | undefined;
  readonly failure: FailureReason | null;
  readonly start: () => void;
  /** Takes the result or failure of the last search off the dialog. */
  readonly forget: () => void;
}

/** The searches for more bookings that this dialog has started or found going. Older ones are no news to it. */
function useSearch(goal: Goal): Search {
  const { data, error } = useGoalMatch(goal.id, !goal.archived && goal.automatic === 'active');
  const request = useRequestGoalMatch(goal.id);
  const [followed, setFollowed] = useState(false);
  const going = data?.running === true;
  if (going && !followed) setFollowed(true);
  const running = request.isPending || going;
  const ended = followed && !running && request.error === null ? data : undefined;
  const failure = () => {
    if (request.error !== null) return reasonOf(request.error);
    // Without a number the run failed, or the server has started again since.
    if (ended?.tagged === null) return 'unknown';
    return going && error !== null ? reasonOf(error) : null;
  };
  return {
    running,
    found: ended?.tagged ?? undefined,
    failure: failure(),
    start: () => {
      setFollowed(true);
      request.mutate();
    },
    forget: () => {
      setFollowed(false);
      request.reset();
    },
  };
}

interface FindMatchesProps {
  /** The user has tagged enough bookings for more to be found. */
  readonly known: boolean;
  readonly busy: boolean;
  readonly running: boolean;
  /** How many bookings the last search tagged; `undefined` before one and after another change. */
  readonly found: number | undefined;
  readonly onFind: () => void;
}

function foundText(found: number): string {
  if (found === 0) return 'No new matches';
  return `${found} ${found === 1 ? 'booking' : 'bookings'} tagged`;
}

/** Searches for more bookings and says how many it tagged, or says what the search needs first. */
function FindMatches({ known, busy, running, found, onFind }: FindMatchesProps) {
  if (!known) {
    return <p className="text-sm text-muted-foreground">Tag two payments of the same kind, and the next ones are tagged for you.</p>;
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button type="button" variant="outline" size="sm" aria-disabled={busy} onClick={onFind}>
        {running ? <Spinner aria-hidden="true" /> : null}
        Find matching bookings
      </Button>
      <p data-slot="match-report" role="status" aria-live="polite" className="text-sm text-muted-foreground tabular-nums">
        {found === undefined ? null : foundText(found)}
      </p>
    </div>
  );
}

function BookingsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Bookings, loading" className="flex flex-col gap-3">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}

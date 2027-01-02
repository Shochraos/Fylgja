import { type Ref, useId } from 'react';
import { FullText } from '@/components/FullText';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Spinner } from '@/components/ui/spinner';
import { todayInBerlin } from '@/lib/berlin-day';
import { formatDay } from '@/lib/format';
import type { GoalBooking } from '@/lib/goal-reads';
import { useLocale } from '@/lib/locale';
import { useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

export type TagAction = 'confirm' | 'remove';

interface GoalBookingRowProps {
  readonly booking: GoalBooking;
  /** The amount as it counts towards the goal, in minor units. */
  readonly countedMinor: string;
  /** What the row's buttons do; `null` for a list that cannot change. */
  readonly onAction: ((action: TagAction) => void) | null;
  /** Some write is running: every button waits. */
  readonly busy: boolean;
  /** The action of this row that is running. */
  readonly running: TagAction | null;
  readonly removeRef: Ref<HTMLButtonElement>;
}

/** One tagged booking: its text, day, account and counted amount, with Confirm for an automatic tag and Remove. */
export function GoalBookingRow({ booking, countedMinor, onAction, busy, running, removeRef }: GoalBookingRowProps) {
  const titleId = useId();
  const locale = useLocale();
  const signed = useShownChange();
  const description = booking.description ?? 'No description';
  const day = formatDay(booking.bookingDate, locale, todayInBerlin());
  const automatic = booking.source !== 'user';
  // Payments of one kind share their text, so the day tells the buttons apart.
  const named = `${description}, ${day}`;
  return (
    <li aria-labelledby={titleId}>
      <Item size="dense">
        <ItemContent>
          <ItemTitle id={titleId}>
            <FullText>{description}</FullText>
          </ItemTitle>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ItemDescription clamp={false} className="min-w-0">
              <FullText lines={2}>
                <span className="whitespace-nowrap">{day}</span>
                {'\u00a0· '}
                {booking.account.displayName}
              </FullText>
            </ItemDescription>
            {automatic ? <Badge variant="outline">Automatic</Badge> : null}
          </div>
        </ItemContent>
        {/* The tone keeps the direction while amounts are hidden, as in the other lists. */}
        <span className={cn('font-medium tabular-nums', BigInt(countedMinor) > 0n && 'text-positive')}>
          {signed(countedMinor, booking.currency)}
        </span>
        {onAction === null ? null : (
          <ItemActions className="w-full justify-end sm:w-44">
            {automatic ? (
              <TagButton label="Confirm" named={named} busy={busy} running={running === 'confirm'} onClick={() => onAction('confirm')} />
            ) : null}
            <TagButton
              ref={removeRef}
              label="Remove"
              named={named}
              busy={busy}
              running={running === 'remove'}
              onClick={() => onAction('remove')}
            />
          </ItemActions>
        )}
      </Item>
    </li>
  );
}

interface TagButtonProps {
  readonly ref?: Ref<HTMLButtonElement>;
  readonly label: 'Confirm' | 'Remove';
  /** The booking, for the button's accessible name. */
  readonly named: string;
  readonly busy: boolean;
  readonly running: boolean;
  readonly onClick: () => void;
}

function TagButton({ ref, label, named, busy, running, onClick }: TagButtonProps) {
  return (
    <Button
      ref={ref}
      type="button"
      variant={label === 'Confirm' ? 'outline' : 'ghost'}
      size="sm"
      aria-label={`${label} ${named}`}
      aria-disabled={busy}
      onClick={onClick}
    >
      {running ? <Spinner aria-hidden="true" /> : null}
      {label}
    </Button>
  );
}

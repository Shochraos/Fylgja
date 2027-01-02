import { FlagIcon, PlusIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { FullText } from '@/components/FullText';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { FocusReturnContext } from '@/hooks/focus-return';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { shownOccurrence } from '@/lib/event-occurrence';
import { type PlannedEvent, useForecastEvents } from '@/lib/forecast-reads';
import { formatFullDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { PlannedEventDialog, type PlannedEventTarget } from './PlannedEventDialog';

// The panel's planned events: an add button
// beside the title and one row per event in the server's order, which opens
// it for editing. A yearly row shows its next day, a once row its own day. A dialog whose row is gone (a deleted event) returns the
// focus to the section's heading.

interface PlannedEventsProps {
  /** The currency new events take; `null` renders no add button. */
  readonly currency: string | null;
}

export function PlannedEvents({ currency }: PlannedEventsProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [target, setTarget] = useState<PlannedEventTarget | null>(null);
  const [open, setOpen] = useState(false);
  // Each opening starts the form over.
  const [opening, setOpening] = useState(0);
  const show = (next: PlannedEventTarget) => {
    setTarget(next);
    setOpening(opening + 1);
    setOpen(true);
  };

  return (
    <FocusReturnContext value={() => heading.current?.focus()}>
      <PagePanelSection
        title="Planned events"
        headingRef={heading}
        action={
          currency === null ? undefined : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Add a planned event"
              onClick={() => show({ mode: 'add', currency })}
            >
              <PlusIcon aria-hidden="true" strokeWidth={1.75} />
            </Button>
          )
        }
      >
        <EventList onEdit={(event) => show({ mode: 'edit', event })} />
      </PagePanelSection>
      {target === null ? null : <PlannedEventDialog key={opening} target={target} open={open} onOpenChange={setOpen} />}
    </FocusReturnContext>
  );
}

function EventList({ onEdit }: { readonly onEdit: (event: PlannedEvent) => void }) {
  const events = useForecastEvents();
  if (events.data === undefined) {
    return events.isError ? (
      <ErrorAlert
        title="Planned events could not be loaded"
        message={messageFor(reasonOf(events.error))}
        onRetry={() => void events.refetch()}
      />
    ) : (
      <div role="status" aria-busy="true" aria-label="Planned events, loading" className="flex flex-col gap-3">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  if (events.data.length === 0) return <p className="text-sm text-muted-foreground">No planned events</p>;
  return (
    <ul className="-mx-2 flex flex-col gap-0.5">
      {events.data.map((event) => (
        <EventRow key={event.id} event={event} onEdit={onEdit} />
      ))}
    </ul>
  );
}

function EventRow({ event, onEdit }: { readonly event: PlannedEvent; readonly onEdit: (event: PlannedEvent) => void }) {
  const locale = useLocale();
  const shownChange = useShownChange();
  const { day, past } = shownOccurrence(event, todayInBerlin());
  return (
    <li>
      <Item asChild size="dense">
        <button type="button" className="cursor-pointer text-left hover:bg-muted" onClick={() => onEdit(event)}>
          <ItemMedia>
            <FlagIcon aria-hidden="true" strokeWidth={1.75} className="size-4 text-chart-5" />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              <FullText>{event.name}</FullText>
            </ItemTitle>
            <ItemDescription>
              {formatFullDay(day, locale)}
              {event.repeat === 'yearly' ? ' · yearly' : ''}
              {past ? ' · Past' : ''}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <span className={cn('font-medium tabular-nums', !event.amountMinor.startsWith('-') && 'text-positive')}>
              {shownChange(event.amountMinor, event.currency)}
            </span>
          </ItemActions>
        </button>
      </Item>
    </li>
  );
}

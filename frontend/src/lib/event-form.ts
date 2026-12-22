import { messageFor } from './auth-messages';
import { earliestEntryDay } from './berlin-day';
import { forecastAmountText, readForecastAmount } from './forecast-amount-input';
import type { PlannedEvent } from './forecast-reads';
import type { NewPlannedEvent, PlannedEventChange } from './forecast-writes';

// The planned-event dialog's fields and the event they make: a name, a day,
// an amount without a sign, its direction and whether it repeats each year.
// The amount takes the event's currency; a change sends only what differs.

export type EventDirection = 'out' | 'in';
export type EventRepeat = PlannedEvent['repeat'];

export interface EventDraft {
  readonly name: string;
  readonly day: string;
  /** As typed, in the user's locale, without a sign. */
  readonly amount: string;
  readonly direction: EventDirection;
  readonly repeat: EventRepeat;
}

export interface EventDraftErrors {
  readonly name?: string;
  readonly day?: string;
  readonly amount?: string;
}

export type EventForm = { readonly event: NewPlannedEvent } | { readonly errors: EventDraftErrors };

/** The longest name the API takes (`displayLabelMaximum` in backend/src/banking/display-label.ts). */
const maxNameLength = 100;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const controlCharacter = /\p{Cc}/u;

/** An empty draft: money out, once. */
export const newEventDraft: EventDraft = { name: '', day: '', amount: '', direction: 'out', repeat: 'once' };

/** The draft that shows `event` for editing, its amount written in `locale`. */
export function eventDraftOf(event: PlannedEvent, locale: string): EventDraft {
  return {
    name: event.name,
    day: event.day,
    amount: forecastAmountText(event.amountMinor, event.currency, locale),
    direction: event.amountMinor.startsWith('-') ? 'out' : 'in',
    repeat: event.repeat,
  };
}

/** What to tell the user about a name the API refuses, or `undefined`. */
export function nameError(name: string): string | undefined {
  const trimmed = name.trim();
  const length = [...trimmed].length;
  return length === 0 || length > maxNameLength || controlCharacter.test(trimmed) ? messageFor('nameInvalid') : undefined;
}

/** Planned events may lie in the future, so the shared `dayInvalid` message ("… and today") does not fit them. */
const eventDayMessage = 'Choose a day from 1 Jan 1900 on.';

function dayError(day: string): string | undefined {
  if (!isoDay.test(day)) return 'Enter a day.';
  return day < earliestEntryDay ? eventDayMessage : undefined;
}

/** The event `draft` makes in `currency`, or what to tell the user per field. */
export function readEventDraft(draft: EventDraft, locale: string, currency: string): EventForm {
  const name = nameError(draft.name);
  const day = dayError(draft.day);
  const amount = readForecastAmount(draft.amount, locale, currency, 'refused');
  if (name !== undefined || day !== undefined || 'message' in amount) {
    return {
      errors: {
        ...(name === undefined ? {} : { name }),
        ...(day === undefined ? {} : { day }),
        ...('message' in amount ? { amount: amount.message } : {}),
      },
    };
  }
  return {
    event: {
      name: draft.name.trim(),
      day: draft.day,
      amountMinor: draft.direction === 'out' ? `-${amount.minor}` : amount.minor,
      currency,
      repeat: draft.repeat,
    },
  };
}

/** The fields of `next` that differ from `event`; the currency never changes. */
export function eventChange(event: PlannedEvent, next: NewPlannedEvent): PlannedEventChange {
  return {
    ...(next.name === event.name ? {} : { name: next.name }),
    ...(next.day === event.day ? {} : { day: next.day }),
    ...(next.amountMinor === event.amountMinor ? {} : { amountMinor: next.amountMinor }),
    ...(next.repeat === event.repeat ? {} : { repeat: next.repeat }),
  };
}

/** What a refused event write tells the user: the shared message, with the day bound that fits planned events. */
export function eventFailureMessage(reason: string): string {
  return reason === 'dayInvalid' ? eventDayMessage : messageFor(reason);
}

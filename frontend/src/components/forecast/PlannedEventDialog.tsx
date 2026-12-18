import { Trash2Icon } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { earliestEntryDay } from '@/lib/berlin-day';
import {
  type EventDirection,
  type EventDraft,
  type EventDraftErrors,
  type EventRepeat,
  eventChange,
  eventDraftOf,
  eventFailureMessage,
  newEventDraft,
  readEventDraft,
} from '@/lib/event-form';
import { currencySymbol } from '@/lib/forecast-amount-input';
import type { PlannedEvent } from '@/lib/forecast-reads';
import { useCreateEvent, useDeleteEvent, useUpdateEvent } from '@/lib/forecast-writes';
import { useLocale } from '@/lib/locale';

// "Add a planned event" in a currency, or "Edit planned event" with Delete
// behind a confirmation. Edit keeps the event's currency and sends only what
// changed. The fields show real amounts also while amounts are hidden.

export type PlannedEventTarget =
  | { readonly mode: 'add'; readonly currency: string }
  | { readonly mode: 'edit'; readonly event: PlannedEvent };

interface PlannedEventDialogProps {
  readonly target: PlannedEventTarget;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function PlannedEventDialog({ target, open, onOpenChange }: PlannedEventDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <EventForm target={target} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

const directionLabels: Readonly<Record<EventDirection, string>> = { out: 'Money out', in: 'Money in' };
const repeatLabels: Readonly<Record<EventRepeat, string>> = { once: 'Once', yearly: 'Every year' };

function EventForm({ target, onDone }: { readonly target: PlannedEventTarget; readonly onDone: () => void }) {
  const locale = useLocale();
  const create = useCreateEvent();
  const update = useUpdateEvent();
  const id = useId();
  const [draft, setDraft] = useState<EventDraft>(() => (target.mode === 'add' ? newEventDraft : eventDraftOf(target.event, locale)));
  const [errors, setErrors] = useState<EventDraftErrors>({});
  const currency = target.mode === 'add' ? target.currency : target.event.currency;
  const pending = create.isPending || update.isPending;
  const failed = create.error ?? update.error;
  const edit = (change: Partial<EventDraft>) => setDraft({ ...draft, ...change });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    create.reset();
    update.reset();
    const form = readEventDraft(draft, locale, currency);
    if ('errors' in form) {
      setErrors(form.errors);
      return;
    }
    setErrors({});
    if (target.mode === 'add') {
      create.mutate(form.event, { onSuccess: onDone });
      return;
    }
    const change = eventChange(target.event, form.event);
    if (Object.keys(change).length === 0) onDone();
    else update.mutate({ id: target.event.id, change }, { onSuccess: onDone });
  };

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{target.mode === 'add' ? 'Add a planned event' : 'Edit planned event'}</DialogTitle>
      </DialogHeader>
      {failed === null ? null : <FailureAlert message={eventFailureMessage(reasonOf(failed))} />}
      <FieldGroup>
        <TextField id={`${id}-name`} label="Name" error={errors.name}>
          {(props) => (
            <Input {...props} type="text" autoComplete="off" value={draft.name} onChange={(e) => edit({ name: e.target.value })} />
          )}
        </TextField>
        <TextField id={`${id}-day`} label="Date" error={errors.day}>
          {(props) => (
            <Input {...props} type="date" min={earliestEntryDay} value={draft.day} onChange={(e) => edit({ day: e.target.value })} />
          )}
        </TextField>
        <TextField id={`${id}-amount`} label="Amount" error={errors.amount}>
          {(props) => (
            <InputGroup>
              <InputGroupInput
                {...props}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={draft.amount}
                onChange={(e) => edit({ amount: e.target.value })}
              />
              <InputGroupAddon align="inline-end">{currencySymbol(currency, locale)}</InputGroupAddon>
            </InputGroup>
          )}
        </TextField>
        <ChoiceField
          id={`${id}-direction`}
          legend="Direction"
          labels={directionLabels}
          value={draft.direction}
          onChange={(direction) => edit({ direction })}
        />
        <ChoiceField
          id={`${id}-repeat`}
          legend="Repeat"
          labels={repeatLabels}
          value={draft.repeat}
          onChange={(repeat) => edit({ repeat })}
        />
      </FieldGroup>
      <DialogFooter>
        {target.mode === 'edit' ? <DeleteEvent event={target.event} onDeleted={onDone} /> : null}
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={pending}>
          {pending ? <Spinner aria-hidden="true" /> : null}
          {target.mode === 'add' ? 'Add event' : 'Save'}
        </Button>
      </DialogFooter>
    </form>
  );
}

interface ControlProps {
  readonly id: string;
  readonly 'aria-invalid': true | undefined;
  readonly 'aria-describedby': string | undefined;
}

interface TextFieldProps {
  readonly id: string;
  readonly label: string;
  readonly error: string | undefined;
  readonly children: (props: ControlProps) => ReactNode;
}

/** A labelled control with its problem under it. */
function TextField({ id, label, error, children }: TextFieldProps) {
  const errorId = `${id}-error`;
  return (
    <Field data-invalid={error !== undefined || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {children({
        id,
        'aria-invalid': error === undefined ? undefined : true,
        'aria-describedby': error === undefined ? undefined : errorId,
      })}
      {error === undefined ? null : <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}

interface ChoiceFieldProps<V extends string> {
  readonly id: string;
  readonly legend: string;
  readonly labels: Readonly<Record<V, string>>;
  readonly value: V;
  readonly onChange: (value: V) => void;
}

/** Two or more choice cards side by side under a legend. */
function ChoiceField<V extends string>({ id, legend, labels, value, onChange }: ChoiceFieldProps<V>) {
  const legendId = `${id}-legend`;
  const values = Object.keys(labels) as V[];
  return (
    <FieldSet>
      <FieldLegend id={legendId} variant="label">
        {legend}
      </FieldLegend>
      <RadioGroup
        aria-labelledby={legendId}
        value={value}
        onValueChange={(next) => {
          if (Object.hasOwn(labels, next)) onChange(next as V);
        }}
        className="grid-cols-2"
      >
        {values.map((choice) => (
          <FieldLabel key={choice} htmlFor={`${id}-${choice}`}>
            <Field orientation="horizontal">
              <RadioGroupItem value={choice} id={`${id}-${choice}`} />
              <FieldTitle>{labels[choice]}</FieldTitle>
            </Field>
          </FieldLabel>
        ))}
      </RadioGroup>
    </FieldSet>
  );
}

/** "Delete event", asked first: the event leaves the forecast. */
function DeleteEvent({ event, onDeleted }: { readonly event: PlannedEvent; readonly onDeleted: () => void }) {
  const remove = useDeleteEvent();
  return (
    <AlertDialog
      onOpenChange={() => {
        // A failure belongs to the confirmation it was shown in, also one that answered after it closed: each opening
        // and closing starts clean. A pending or finished delete keeps its state, which closes the edit dialog.
        if (remove.isError) remove.reset();
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" className="sm:mr-auto">
          <Trash2Icon aria-hidden="true" strokeWidth={1.75} />
          Delete event
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        onCloseAutoFocus={(focus) => {
          // Deleted: the edit dialog closes too and the planned events' heading takes the focus.
          if (remove.isSuccess) focus.preventDefault();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {event.name}?</AlertDialogTitle>
          <AlertDialogDescription>It leaves the forecast.</AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError ? <FailureAlert message={eventFailureMessage(reasonOf(remove.error))} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* A plain button: the dialog stays open while the deletion runs and when it fails. */}
          <Button
            type="button"
            variant="destructive"
            aria-disabled={remove.isPending}
            onClick={() => remove.mutate(event.id, { onSuccess: onDeleted })}
          >
            {remove.isPending ? <Spinner aria-hidden="true" /> : null}
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

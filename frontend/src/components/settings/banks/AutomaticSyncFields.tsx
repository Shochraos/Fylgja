import { useId } from 'react';
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { AutomaticSync } from '@/lib/bank-login-actions';

interface AutomaticSyncFieldsProps {
  readonly value: AutomaticSync;
  readonly onChange: (value: AutomaticSync) => void;
  /** Shown under the time when the form refused it. */
  readonly timeError?: string | undefined;
}

/** A login's automatic sync: the daily switch and its time, Europe/Berlin wall time. */
export function AutomaticSyncFields({ value, onChange, timeError }: AutomaticSyncFieldsProps) {
  const id = useId();
  const switchId = `${id}-switch`;
  const switchHintId = `${id}-switch-hint`;
  const timeId = `${id}-time`;
  const timeHintId = `${id}-time-hint`;
  const timeErrorId = `${id}-time-error`;
  return (
    <>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={switchId}>Sync automatically every day</FieldLabel>
          <FieldDescription id={switchHintId}>Pauses by itself while ING waits for you to sign in.</FieldDescription>
        </FieldContent>
        <Switch
          id={switchId}
          checked={value.enabled}
          aria-describedby={switchHintId}
          onCheckedChange={(enabled) => onChange({ ...value, enabled })}
        />
      </Field>
      <Field data-disabled={!value.enabled}>
        <FieldLabel htmlFor={timeId}>Sync time</FieldLabel>
        <Input
          id={timeId}
          type="time"
          step={60}
          required
          disabled={!value.enabled}
          value={value.time}
          aria-invalid={timeError === undefined ? undefined : true}
          aria-describedby={timeError === undefined ? timeHintId : timeErrorId}
          onChange={(event) => onChange({ ...value, time: event.currentTarget.value })}
        />
        {timeError === undefined ? (
          <FieldDescription id={timeHintId}>German time (Europe/Berlin).</FieldDescription>
        ) : (
          <FieldError id={timeErrorId}>{timeError}</FieldError>
        )}
      </Field>
    </>
  );
}

import { useId } from 'react';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

interface TextFieldProps {
  readonly name: string;
  readonly label: string;
  readonly autoComplete: 'username' | 'name';
  readonly error?: string | undefined;
}

/** A labelled text input of an auth form with its error. */
export function TextField({ name, label, autoComplete, error }: TextFieldProps) {
  const id = useId();
  const errorId = error === undefined ? undefined : `${id}-error`;
  // Usernames are lower case; keep phones from capitalising or correcting them.
  const verbatim = autoComplete === 'username' ? ({ autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const) : {};
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        name={name}
        type="text"
        autoComplete={autoComplete}
        required
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={errorId}
        {...verbatim}
      />
      {errorId === undefined ? null : <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}

import { EyeIcon, EyeOffIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

interface PasswordFieldProps {
  readonly name: string;
  readonly label: string;
  /** `new-password` also states the backend's length rule as hint text, which an error replaces. */
  readonly autoComplete: 'current-password' | 'new-password';
  readonly error?: string | undefined;
  /** For a new password, whether to show the length hint; a repeat field leaves it off. */
  readonly hint?: boolean;
}

/** A password input with a show-password toggle, and below it its error or, for a new password, the length hint. */
export function PasswordField({ name, label, autoComplete, error, hint = true }: PasswordFieldProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const errorId = error === undefined ? undefined : `${id}-error`;
  const hintId = autoComplete === 'new-password' && hint && errorId === undefined ? `${id}-hint` : undefined;
  const Icon = visible ? EyeOffIcon : EyeIcon;
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={errorId ?? hintId}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Show password"
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          <Icon aria-hidden="true" strokeWidth={1.75} />
        </Button>
      </div>
      {hintId === undefined ? null : <FieldDescription id={hintId}>12 to 256 characters</FieldDescription>}
      {errorId === undefined ? null : <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}

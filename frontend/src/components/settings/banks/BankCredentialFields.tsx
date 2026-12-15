import { useId } from 'react';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

// The backend's limits (backend/src/banking/bank-credentials.ts); the browser
// stops typing at them.
const usernameMaximum = 30;
const pinMaximum = 128;

/**
 * The login name and PIN of a bank login, as uncontrolled inputs named
 * `username` and `pin`: the form reads them once on submit, so neither ever
 * sits in component state, and they go with the dialog that shows them.
 */
export function BankCredentialFields() {
  const id = useId();
  const usernameId = `${id}-username`;
  const pinId = `${id}-pin`;
  const pinHintId = `${id}-pin-hint`;
  return (
    <>
      <Field>
        <FieldLabel htmlFor={usernameId}>Login name</FieldLabel>
        <Input
          id={usernameId}
          name="username"
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={usernameMaximum}
          placeholder="Your online banking login"
          required
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={pinId}>PIN</FieldLabel>
        <Input
          id={pinId}
          name="pin"
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={pinMaximum}
          aria-describedby={pinHintId}
          required
        />
        <FieldDescription id={pinHintId}>Stored encrypted on your own server and never shown again.</FieldDescription>
      </Field>
    </>
  );
}

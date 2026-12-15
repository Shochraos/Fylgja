import { type FormEvent, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useSaveAdminSettings } from '@/lib/admin-settings';
import { isProductId, productIdMessage } from '@/lib/admin-settings-input';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { AdminCard } from './AdminCard';

/** Instance settings → Bank access: the FinTS product ID every bank sync sends. */
export function BankAccessSettings({ productId }: { readonly productId: string | null }) {
  const save = useSaveAdminSettings();
  // What the admin typed; until then, and after a save, the field shows the saved ID.
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [refused, setRefused] = useState(false);
  const id = useId();
  const inputId = `${id}-product-id`;
  const noteId = `${id}-note`;
  const value = draft ?? productId ?? '';
  const dirty = value.trim() !== (productId ?? '');

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = value.trim();
    if (!isProductId(next)) {
      save.reset();
      setRefused(true);
      return;
    }
    setRefused(false);
    save.mutate({ productId: next }, { onSuccess: () => setDraft(undefined) });
  };

  const note = refused ? undefined : productId === null ? 'Without it, no bank can be synced.' : undefined;
  return (
    <AdminCard title="Bank access">
      <CardContent>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <Field>
            <FieldLabel htmlFor={inputId}>FinTS product ID</FieldLabel>
            <div className="flex gap-2">
              <Input
                id={inputId}
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={value}
                aria-invalid={refused || undefined}
                aria-describedby={refused || note !== undefined ? noteId : undefined}
                onChange={(event) => {
                  setRefused(false);
                  setDraft(event.currentTarget.value);
                }}
                className="@xl/main:max-w-72"
              />
              <Button type="submit" aria-disabled={!dirty || save.isPending}>
                {save.isPending ? <Spinner aria-hidden="true" /> : null}
                {save.isPending ? 'Saving' : 'Save'}
              </Button>
            </div>
            {refused ? <FieldError id={noteId}>{productIdMessage}</FieldError> : null}
            {note === undefined ? null : <FieldDescription id={noteId}>{note}</FieldDescription>}
          </Field>
          {save.isError ? <FailureAlert message={messageFor(reasonOf(save.error))} /> : null}
        </form>
      </CardContent>
    </AdminCard>
  );
}

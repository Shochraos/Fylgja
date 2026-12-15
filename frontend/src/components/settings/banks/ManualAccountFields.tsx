import { useId } from 'react';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { manualKinds } from '@/lib/account-kinds';
import type { AccountDraft, DraftErrors } from '@/lib/manual-account-draft';
import { KindSelect } from './KindSelect';

interface ManualAccountFieldsProps {
  readonly value: AccountDraft;
  readonly onChange: (draft: AccountDraft) => void;
  readonly errors: DraftErrors;
  /** The currency is set once, when the account is added. */
  readonly withCurrency: boolean;
}

/** A manual account's name, kind and, when it is new, currency. */
export function ManualAccountFields({ value, onChange, errors, withCurrency }: ManualAccountFieldsProps) {
  const id = useId();
  const nameId = `${id}-name`;
  const kindId = `${id}-kind`;
  const currencyId = `${id}-currency`;
  return (
    <div className="grid gap-3 sm:grid-cols-6">
      <Field className="sm:col-span-6">
        <FieldLabel htmlFor={nameId}>Account name</FieldLabel>
        <Input
          id={nameId}
          type="text"
          autoComplete="off"
          value={value.displayName}
          onChange={(event) => onChange({ ...value, displayName: event.target.value })}
          aria-invalid={errors.displayName === undefined ? undefined : true}
          aria-describedby={errors.displayName === undefined ? undefined : `${nameId}-error`}
        />
        {errors.displayName === undefined ? null : <FieldError id={`${nameId}-error`}>{errors.displayName}</FieldError>}
      </Field>
      <Field className={withCurrency ? 'sm:col-span-4' : 'sm:col-span-6'}>
        <FieldLabel htmlFor={kindId}>Kind</FieldLabel>
        <KindSelect id={kindId} options={manualKinds} value={value.kind} onChange={(kind) => onChange({ ...value, kind })} />
      </Field>
      {withCurrency ? (
        <Field className="sm:col-span-2">
          <FieldLabel htmlFor={currencyId}>Currency</FieldLabel>
          <Input
            id={currencyId}
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={3}
            value={value.currency}
            onChange={(event) => onChange({ ...value, currency: event.target.value.toUpperCase() })}
            aria-invalid={errors.currency === undefined ? undefined : true}
            aria-describedby={errors.currency === undefined ? undefined : `${currencyId}-error`}
          />
          {errors.currency === undefined ? null : <FieldError id={`${currencyId}-error`}>{errors.currency}</FieldError>}
        </Field>
      ) : null}
    </div>
  );
}

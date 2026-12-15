import { type FormEvent, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type BalanceFormErrors, readBalanceForm, type TypedBalance } from '@/lib/balance-form';
import { earliestEntryDay, todayInBerlin } from '@/lib/berlin-day';
import { formatAmount, formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { type BalanceEntry, type BalanceFailure, type ManualAccount, useSaveBalances } from '@/lib/manual-banks';
import type { ManualGroup } from '@/lib/manual-groups';

interface UpdateBalancesDialogProps {
  readonly group: ManualGroup;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * "Update balances": one day and a balance per account, typed in the user's
 * locale. A bank saves all of them in one request; accounts under no bank
 * save one by one.
 */
export function UpdateBalancesDialog({ group, open, onOpenChange }: UpdateBalancesDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <UpdateBalancesForm group={group} onSaved={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

const noErrors: BalanceFormErrors = { amounts: {}, paidIns: {} };

/** Names the accounts whose balance was saved, if any, and those whose balance was not. */
function notSavedMessage(failed: readonly BalanceFailure[], sent: readonly BalanceEntry[], accounts: readonly ManualAccount[]): string {
  const listOf = (accountIds: readonly string[]) =>
    new Intl.ListFormat('en', { type: 'conjunction' }).format(
      accountIds.map((accountId) => accounts.find(({ id }) => id === accountId)?.displayName ?? accountId),
    );
  const failedIds = new Set(failed.map(({ accountId }) => accountId));
  const savedIds = sent.map(({ accountId }) => accountId).filter((accountId) => !failedIds.has(accountId));
  const saved = savedIds.length === 0 ? '' : `Saved: ${listOf(savedIds)}. `;
  return `${saved}Not saved: ${listOf([...failedIds])}. ${messageFor(failed[0]?.reason ?? 'unknown')}`;
}

function UpdateBalancesForm({ group, onSaved }: { readonly group: ManualGroup; readonly onSaved: () => void }) {
  const locale = useLocale();
  const [today] = useState(() => todayInBerlin());
  const save = useSaveBalances();
  const id = useId();
  const dayId = `${id}-day`;
  const [day, setDay] = useState(today);
  const [typed, setTyped] = useState<Readonly<Record<string, TypedBalance>>>({});
  const [errors, setErrors] = useState<BalanceFormErrors>(noErrors);
  const [notSaved, setNotSaved] = useState<string | null>(null);

  const type = (accountId: string, change: Partial<TypedBalance>) =>
    setTyped({ ...typed, [accountId]: { amount: '', paidIn: '', ...typed[accountId], ...change } });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    save.reset();
    setNotSaved(null);
    const form = readBalanceForm(day, today, group.accounts, typed, locale);
    if ('errors' in form) {
      setErrors(form.errors);
      return;
    }
    setErrors(noErrors);
    save.mutate(
      { bankId: group.bank?.id ?? null, day, entries: form.entries },
      { onSuccess: (failed) => (failed.length === 0 ? onSaved() : setNotSaved(notSavedMessage(failed, form.entries, group.accounts))) },
    );
  };

  const description =
    group.bank === null
      ? 'Enter the balances of your accounts without a bank on one day. Leave an account empty to skip it.'
      : `Enter the balances at ${group.bank.name} on one day. Leave an account empty to skip it.`;
  const alert = notSaved ?? errors.form ?? (save.isError ? messageFor(reasonOf(save.error)) : undefined);

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Update balances</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {alert === undefined ? null : <FailureAlert message={alert} />}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={dayId}>Day</FieldLabel>
          <Input
            id={dayId}
            type="date"
            min={earliestEntryDay}
            max={today}
            value={day}
            onChange={(event) => setDay(event.target.value)}
            aria-invalid={errors.day === undefined ? undefined : true}
            aria-describedby={errors.day === undefined ? undefined : `${dayId}-error`}
          />
          {errors.day === undefined ? null : <FieldError id={`${dayId}-error`}>{errors.day}</FieldError>}
        </Field>
        {group.accounts.map((account) => (
          <BalanceFields
            key={account.id}
            account={account}
            typed={typed[account.id]}
            onType={(change) => type(account.id, change)}
            amountError={errors.amounts[account.id]}
            paidInError={errors.paidIns[account.id]}
            locale={locale}
            today={today}
          />
        ))}
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={save.isPending}>
          {save.isPending ? <Spinner aria-hidden="true" /> : null}
          {save.isPending ? 'Saving' : 'Save balances'}
        </Button>
      </DialogFooter>
    </form>
  );
}

interface BalanceFieldsProps {
  readonly account: ManualAccount;
  readonly typed: TypedBalance | undefined;
  readonly onType: (change: Partial<TypedBalance>) => void;
  readonly amountError: string | undefined;
  readonly paidInError: string | undefined;
  readonly locale: string;
  readonly today: string;
}

/** One account's balance and, for securities, the amount paid in. */
function BalanceFields({ account, typed, onType, amountError, paidInError, locale, today }: BalanceFieldsProps) {
  const id = useId();
  const amountId = `${id}-amount`;
  const paidInId = `${id}-paid-in`;
  const latest = account.latest;
  const hint = `${account.currency} · ${
    latest === null
      ? 'no balance yet'
      : `newest ${formatAmount(latest.amountMinor, account.currency, locale)} on ${formatDay(latest.day, locale, today)}`
  }`;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field className={account.kind === 'securities' ? undefined : 'sm:col-span-2'}>
        <FieldLabel htmlFor={amountId}>{account.displayName}</FieldLabel>
        <Input
          id={amountId}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={typed?.amount ?? ''}
          onChange={(event) => onType({ amount: event.target.value })}
          aria-invalid={amountError === undefined ? undefined : true}
          aria-describedby={amountError === undefined ? `${amountId}-hint` : `${amountId}-error ${amountId}-hint`}
        />
        {amountError === undefined ? null : <FieldError id={`${amountId}-error`}>{amountError}</FieldError>}
        <FieldDescription id={`${amountId}-hint`}>{hint}</FieldDescription>
      </Field>
      {account.kind === 'securities' ? (
        <Field>
          <FieldLabel htmlFor={paidInId}>Paid in</FieldLabel>
          <Input
            id={paidInId}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            aria-label={`Paid in for ${account.displayName}`}
            value={typed?.paidIn ?? ''}
            onChange={(event) => onType({ paidIn: event.target.value })}
            aria-invalid={paidInError === undefined ? undefined : true}
            aria-describedby={paidInError === undefined ? `${paidInId}-hint` : `${paidInId}-error ${paidInId}-hint`}
          />
          {paidInError === undefined ? null : <FieldError id={`${paidInId}-error`}>{paidInError}</FieldError>}
          <FieldDescription id={`${paidInId}-hint`}>Optional. What you put in so far.</FieldDescription>
        </Field>
      ) : null}
    </div>
  );
}

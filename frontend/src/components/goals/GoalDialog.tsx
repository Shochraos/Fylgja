import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { ChoiceField } from '@/components/forms/ChoiceField';
import { LabelledField } from '@/components/forms/LabelledField';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { todayInBerlin } from '@/lib/berlin-day';
import { currencySymbol } from '@/lib/forecast-amount-input';
import { accountsForChange, type GoalAccounts } from '@/lib/goal-accounts';
import {
  type GoalCounting,
  type GoalDraft,
  type GoalErrors,
  type GoalFields,
  goalChangeOf,
  goalDraftOf,
  goalFailure,
  latestTargetDay,
  newGoalDraft,
  newGoalOf,
  readGoalDraft,
} from '@/lib/goal-form';
import type { Goal } from '@/lib/goal-reads';
import { useChangeGoal, useCreateGoal } from '@/lib/goal-writes';
import { useLocale } from '@/lib/locale';
import { GoalAccountSelect } from './GoalAccountSelect';

// "Add goal" with what counts towards it, or "Edit goal", where the kind stays
// and the account changes only where the API lets it. The fields show real
// amounts also while amounts are hidden.

export type GoalTarget = { readonly mode: 'add' } | { readonly mode: 'edit'; readonly goal: Goal };

interface GoalDialogProps {
  readonly target: GoalTarget;
  readonly accounts: GoalAccounts;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function GoalDialog({ target, accounts, open, onOpenChange }: GoalDialogProps) {
  const onDone = () => onOpenChange(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        {target.mode === 'add' ? (
          <AddGoalForm accounts={accounts} onDone={onDone} />
        ) : (
          <EditGoalForm goal={target.goal} accounts={accounts} onDone={onDone} />
        )}
      </DialogContent>
    </Dialog>
  );
}

const countingLabels: Readonly<Record<GoalCounting, string>> = { tagged: 'Tagged bookings', balance: 'Account balance' };

function AddGoalForm({ accounts, onDone }: { readonly accounts: GoalAccounts; readonly onDone: () => void }) {
  const id = useId();
  const create = useCreateGoal();
  // Bookings to tag need a bank account; a manual account only has a balance.
  const taggable = accounts.tagged.length > 0;
  const [counting, setCounting] = useState<GoalCounting>(taggable ? 'tagged' : 'balance');
  const [chosen, setChosen] = useState<Readonly<Partial<Record<GoalCounting, string>>>>({});
  const offered = accounts[counting];
  const account = offered.find(({ value }) => value === chosen[counting]) ?? offered[0];
  return (
    <GoalForm
      title="Add goal"
      submitLabel="Add goal"
      initial={newGoalDraft}
      currency={account?.currency ?? 'EUR'}
      keptDay={null}
      withStarting={counting === 'tagged'}
      pending={create.isPending}
      error={create.error}
      onSubmit={(fields) => {
        if (account !== undefined) create.mutate(newGoalOf(fields, counting, account), { onSuccess: onDone });
      }}
    >
      <ChoiceField
        id={`${id}-counting`}
        legend="What counts"
        labels={taggable ? countingLabels : { balance: countingLabels.balance }}
        value={counting}
        onChange={setCounting}
      />
      <GoalAccountSelect
        id={`${id}-account`}
        accounts={offered}
        value={account?.value}
        onChange={(value) => setChosen({ ...chosen, [counting]: value })}
        noneLabel="No account"
      />
    </GoalForm>
  );
}

interface EditGoalFormProps {
  readonly goal: Goal;
  readonly accounts: GoalAccounts;
  readonly onDone: () => void;
}

function EditGoalForm({ goal, accounts, onDone }: EditGoalFormProps) {
  const id = useId();
  const locale = useLocale();
  const save = useChangeGoal();
  const [chosen, setChosen] = useState(goal.account?.id);
  const offered = accountsForChange(goal, accounts);
  return (
    <GoalForm
      title="Edit goal"
      submitLabel="Save"
      initial={goalDraftOf(goal, locale)}
      currency={goal.currency}
      keptDay={goal.targetDay}
      withStarting={goal.kind !== 'balance'}
      pending={save.isPending}
      error={save.error}
      onSubmit={(fields) => {
        const change = goalChangeOf(
          goal,
          fields,
          offered?.find(({ value }) => value === chosen),
        );
        if (Object.keys(change).length === 0) onDone();
        else save.mutate({ id: goal.id, change }, { onSuccess: onDone });
      }}
    >
      {offered === null ? null : (
        <GoalAccountSelect
          id={`${id}-account`}
          accounts={offered}
          value={chosen}
          onChange={setChosen}
          noneLabel={`No account in ${goal.currency}`}
        />
      )}
    </GoalForm>
  );
}

interface GoalFormProps {
  readonly title: string;
  readonly submitLabel: string;
  readonly initial: GoalDraft;
  /** The currency both amounts are typed in. */
  readonly currency: string;
  readonly keptDay: string | null;
  readonly withStarting: boolean;
  readonly pending: boolean;
  /** The last write's failure, shown until the next submit. */
  readonly error: Error | null;
  readonly onSubmit: (fields: GoalFields) => void;
  /** What counts: between the target and what is already saved. */
  readonly children: ReactNode;
}

function GoalForm({ title, submitLabel, initial, currency, keptDay, withStarting, pending, error, onSubmit, children }: GoalFormProps) {
  const id = useId();
  const locale = useLocale();
  const today = todayInBerlin();
  const day = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(initial);
  const [found, setFound] = useState<GoalErrors | null>(null);
  const edit = (change: Partial<GoalDraft>) => setDraft({ ...draft, ...change });
  const failure = found !== null || error === null ? null : goalFailure(reasonOf(error), locale);
  const errors: GoalErrors = found ?? (failure === null || failure.field === null ? {} : { [failure.field]: failure.message });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    // Without its field, what is already saved is not read either.
    const read = readGoalDraft(withStarting ? draft : { ...draft, starting: '' }, {
      locale,
      currency,
      today,
      keptDay,
      dayIncomplete: day.current?.validity.badInput ?? false,
    });
    if ('errors' in read) {
      setFound(read.errors);
      return;
    }
    setFound(null);
    onSubmit(read.fields);
  };

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      {failure?.field === null ? <FailureAlert message={failure.message} /> : null}
      <FieldGroup>
        <LabelledField id={`${id}-name`} label="Name" error={errors.name}>
          {(props) => (
            <Input {...props} type="text" autoComplete="off" value={draft.name} onChange={(e) => edit({ name: e.target.value })} />
          )}
        </LabelledField>
        <AmountField
          id={`${id}-target`}
          label="Target amount"
          error={errors.target}
          currency={currency}
          value={draft.target}
          onChange={(target) => edit({ target })}
        />
        <LabelledField id={`${id}-day`} label="Target date (optional)" error={errors.targetDay}>
          {(props) => (
            <Input
              {...props}
              ref={day}
              type="date"
              min={today}
              max={latestTargetDay}
              value={draft.targetDay}
              onChange={(e) => edit({ targetDay: e.target.value })}
            />
          )}
        </LabelledField>
        {children}
        {withStarting ? (
          <AmountField
            id={`${id}-starting`}
            label="Already saved"
            error={errors.starting}
            currency={currency}
            value={draft.starting}
            onChange={(starting) => edit({ starting })}
          />
        ) : null}
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={pending}>
          {pending ? <Spinner aria-hidden="true" /> : null}
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

interface AmountFieldProps {
  readonly id: string;
  readonly label: string;
  readonly error: string | undefined;
  readonly currency: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}

function AmountField({ id, label, error, currency, value, onChange }: AmountFieldProps) {
  const locale = useLocale();
  return (
    <LabelledField id={id} label={label} error={error}>
      {(props) => (
        <InputGroup>
          <InputGroupInput
            {...props}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          <InputGroupAddon align="inline-end">{currencySymbol(currency, locale)}</InputGroupAddon>
        </InputGroup>
      )}
    </LabelledField>
  );
}

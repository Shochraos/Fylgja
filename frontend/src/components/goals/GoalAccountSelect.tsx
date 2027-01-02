import { FullText } from '@/components/FullText';
import { Field, FieldLabel } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { GoalAccount } from '@/lib/goal-accounts';

interface GoalAccountSelectProps {
  readonly id: string;
  readonly accounts: readonly GoalAccount[];
  /** `undefined` asks for a choice. */
  readonly value: string | undefined;
  readonly onChange: (value: string) => void;
  /** What the control says when `accounts` is empty. */
  readonly noneLabel: string;
}

/** The account a goal counts on. */
export function GoalAccountSelect({ id, accounts, value, onChange, noneLabel }: GoalAccountSelectProps) {
  const none = accounts.length === 0;
  return (
    <Field>
      <FieldLabel htmlFor={id}>Account</FieldLabel>
      <Select value={value ?? ''} onValueChange={onChange} disabled={none}>
        <SelectTrigger id={id} className="w-full">
          <FullText>
            <SelectValue placeholder={none ? noneLabel : 'Choose an account'} />
          </FullText>
        </SelectTrigger>
        <SelectContent>
          {accounts.map((account) => (
            <SelectItem key={account.value} value={account.value}>
              {account.label}
              {account.number === null ? null : <span className="text-xs text-muted-foreground tabular-nums"> {account.number}</span>}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

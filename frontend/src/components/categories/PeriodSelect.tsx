import { type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLocale } from '@/lib/locale';
import { monthText, periodText } from '@/lib/spending-labels';
import { type DayRange, isReadableRange, type PeriodChoice, periodRange, recentMonths } from '@/lib/spending-periods';

// The spending charts' period: the current month and the eleven before it,
// "Last 3 months", "This year" and "Custom range", which opens two native date
// inputs beside the select (ruling 6). A custom range past 366 days is refused
// in the field; a start after the end is refused by the inputs' own bounds.

interface PeriodSelectProps {
  readonly choice: PeriodChoice;
  readonly today: string;
  readonly onChange: (choice: PeriodChoice) => void;
}

/** The select's value for a choice; an applied custom range has no item, so picking "Custom range" again still opens it. */
function selectValueOf(choice: PeriodChoice): string {
  return choice.kind === 'month' ? `month:${choice.month}` : choice.kind === 'custom' ? 'custom:applied' : choice.kind;
}

export function PeriodSelect({ choice, today, onChange }: PeriodSelectProps) {
  const locale = useLocale();
  const anchor = useRef<HTMLDivElement>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const shown = periodRange(choice, today);

  const choose = (value: string) => {
    if (value === 'custom') {
      // After the select has closed and given the focus back to its trigger, so the popover keeps it.
      window.setTimeout(() => setCustomOpen(true), 0);
      return;
    }
    if (value === 'last3' || value === 'year') onChange({ kind: value });
    else if (value.startsWith('month:')) onChange({ kind: 'month', month: value.slice('month:'.length) });
  };

  return (
    <Popover open={customOpen} onOpenChange={setCustomOpen}>
      <PopoverAnchor asChild>
        <div ref={anchor}>
          <Select value={selectValueOf(choice)} onValueChange={choose}>
            <SelectTrigger aria-label="Period" size="sm" className="max-w-56">
              <SelectValue>{periodText(choice, locale, today)}</SelectValue>
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              {recentMonths(today).map((month) => (
                <SelectItem key={month} value={`month:${month}`}>
                  {monthText(month, locale)}
                </SelectItem>
              ))}
              <SelectSeparator />
              <SelectItem value="last3">Last 3 months</SelectItem>
              <SelectItem value="year">This year</SelectItem>
              <SelectItem value="custom">Custom range</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="end"
        aria-label="Custom range"
        className="w-72"
        onFocusOutside={(event) => {
          if (anchor.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        <CustomRangeForm
          initial={{ from: shown.from, to: shown.labelTo }}
          onApply={(range) => {
            onChange({ kind: 'custom', ...range });
            setCustomOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

interface CustomRangeFormProps {
  readonly initial: DayRange;
  readonly onApply: (range: DayRange) => void;
}

function CustomRangeForm({ initial, onApply }: CustomRangeFormProps) {
  const fromId = useId();
  const toId = useId();
  const errorId = useId();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [tooLong, setTooLong] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // The browser has checked both days and their order (`required`, `min`).
    if (!isReadableRange({ from, to })) {
      setTooLong(true);
      return;
    }
    onApply({ from, to });
  };

  return (
    <form onSubmit={submit}>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={fromId}>From</FieldLabel>
          <Input
            id={fromId}
            type="date"
            required
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
              setTooLong(false);
            }}
          />
        </Field>
        <Field data-invalid={tooLong || undefined}>
          <FieldLabel htmlFor={toId}>To</FieldLabel>
          <Input
            id={toId}
            type="date"
            required
            min={from}
            value={to}
            aria-invalid={tooLong || undefined}
            aria-describedby={tooLong ? errorId : undefined}
            onChange={(event) => {
              setTo(event.target.value);
              setTooLong(false);
            }}
          />
          {tooLong ? <FieldError id={errorId}>Choose at most 366 days.</FieldError> : null}
        </Field>
        <Button type="submit" size="sm" className="self-end">
          Apply
        </Button>
      </FieldGroup>
    </form>
  );
}

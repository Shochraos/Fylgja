import { type FormEvent, useId, useRef, useState } from 'react';
import { FullText } from '@/components/FullText';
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
// inputs beside the select (ruling 6). An empty day, a start after the end and
// a range past 366 days are refused at the fields.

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
  const shownText = periodText(choice, locale, today);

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
            <SelectTrigger aria-label={`Period: ${shownText}`} size="sm" className="max-w-56">
              <FullText>
                <SelectValue>{shownText}</SelectValue>
              </FullText>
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

/** Why a custom range cannot be applied. */
type RangeProblem = 'empty' | 'order' | 'length';

const problemText: Readonly<Record<RangeProblem, string>> = {
  empty: 'Choose both days.',
  order: 'Choose a start day before the end day.',
  length: 'Choose at most 366 days.',
};

function problemOf({ from, to }: DayRange): RangeProblem | null {
  if (from === '' || to === '') return 'empty';
  if (from > to) return 'order';
  return isReadableRange({ from, to }) ? null : 'length';
}

function CustomRangeForm({ initial, onApply }: CustomRangeFormProps) {
  const fromId = useId();
  const toId = useId();
  const errorId = useId();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [problem, setProblem] = useState<RangeProblem | null>(null);
  // An empty day marks its own field; the order and the length mark the end day.
  const fromInvalid = problem === 'empty' && from === '';
  const toInvalid = (problem === 'empty' && to === '') || problem === 'order' || problem === 'length';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = problemOf({ from, to });
    setProblem(found);
    if (found === null) onApply({ from, to });
  };

  return (
    <form noValidate onSubmit={submit}>
      <FieldGroup>
        <Field data-invalid={fromInvalid || undefined}>
          <FieldLabel htmlFor={fromId}>From</FieldLabel>
          <Input
            id={fromId}
            type="date"
            required
            value={from}
            aria-invalid={fromInvalid || undefined}
            aria-describedby={fromInvalid ? errorId : undefined}
            onChange={(event) => {
              setFrom(event.target.value);
              setProblem(null);
            }}
          />
        </Field>
        <Field data-invalid={toInvalid || undefined}>
          <FieldLabel htmlFor={toId}>To</FieldLabel>
          <Input
            id={toId}
            type="date"
            required
            min={from}
            value={to}
            aria-invalid={toInvalid || undefined}
            aria-describedby={toInvalid ? errorId : undefined}
            onChange={(event) => {
              setTo(event.target.value);
              setProblem(null);
            }}
          />
        </Field>
        {problem === null ? null : <FieldError id={errorId}>{problemText[problem]}</FieldError>}
        <Button type="submit" size="sm" className="self-end">
          Apply
        </Button>
      </FieldGroup>
    </form>
  );
}

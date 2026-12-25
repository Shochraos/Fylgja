import { type KeyboardEvent, useId, useRef, useState } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';
import { separatorsOf } from '@/lib/amount-input';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { currencySymbol, forecastAmountText, readForecastAmount } from '@/lib/forecast-amount-input';
import { type AssumptionChangeOptions, useAssumptionChange } from '@/lib/forecast-assumption-change';
import { type Assumptions, type ReadyForecast, useForecastAssumptions } from '@/lib/forecast-reads';
import { useLocale } from '@/lib/locale';
import { parseReturnInput, showReturn } from '@/lib/return-input';
import { hiddenAmount, useAmountsHidden, useShownAmount } from '@/lib/shown-amount';

// The panel's assumptions: monthly income, the yearly investment return and
// the cash warning. Each field saves on blur and on Enter, and only when its
// value changed; a value that does not read shows its problem under the field
// and saves nothing, and a save that fails shows why there and keeps the text, which Enter sends
// again. The two amounts take the forecast's currency and show only when
// there is one; the return always shows. The income shows only while it counts,
// and one that the user is typing stays until the focus leaves it.

const returnMessage = 'Enter a percentage from −50 to 50 with at most 2 decimals.';

type FieldReading = { readonly change: Partial<Assumptions> | null } | { readonly message: string };

type AmountKey = 'monthlyIncomeMinor' | 'cashWarningMinor';

const amountChange = (key: AmountKey, minor: string | null): Partial<Assumptions> =>
  key === 'monthlyIncomeMinor' ? { monthlyIncomeMinor: minor } : { cashWarningMinor: minor };

interface AssumptionFieldsProps {
  /** The currency of the amounts, `null` when the page has none to offer. */
  readonly currency: string | null;
  /** The ready forecast, for the income the basis averages; `null` without one. */
  readonly forecast: ReadyForecast | null;
  /** Whether the monthly income changes the forecast: not while the model makes the cash. */
  readonly incomeCounts: boolean;
}

export function AssumptionFields({ currency, forecast, incomeCounts }: AssumptionFieldsProps) {
  const assumptions = useForecastAssumptions();
  if (assumptions.data === undefined) {
    return assumptions.isError ? (
      <ErrorAlert
        title="Assumptions could not be loaded"
        message={messageFor(reasonOf(assumptions.error))}
        onRetry={() => void assumptions.refetch()}
      />
    ) : (
      <div role="status" aria-busy="true" aria-label="Assumptions, loading" className="flex flex-col gap-3">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  return <Fields assumptions={assumptions.data} currency={currency} forecast={forecast} incomeCounts={incomeCounts} />;
}

interface FieldsProps extends AssumptionFieldsProps {
  readonly assumptions: Assumptions;
}

function Fields({ assumptions, currency, forecast, incomeCounts }: FieldsProps) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const { change } = useAssumptionChange();
  const [incomeFocused, setIncomeFocused] = useState(false);
  // Adjusting state while rendering: a field that goes with the currency reports no blur.
  if (currency === null && incomeFocused) setIncomeFocused(false);
  const decimal = currency === null ? '.' : separatorsOf(locale, currency).decimal;
  const basisIncome = forecast?.bases.find(({ basis }) => basis === forecast.basis)?.incomeMinor ?? null;

  /** An amount field's reading: empty is no value; otherwise an amount from 0 up, saved only when it differs. */
  const readAmount =
    (currency: string, key: AmountKey) =>
    (text: string): FieldReading => {
      const amount = text.trim() === '' ? { minor: null } : readForecastAmount(text, locale, currency, 'allowed');
      if ('message' in amount) return amount;
      return { change: amount.minor === assumptions[key] ? null : amountChange(key, amount.minor) };
    };
  const amountText = (currency: string, minor: string | null) => (minor === null ? '' : forecastAmountText(minor, currency, locale));

  return (
    <>
      {currency === null || !(incomeCounts || incomeFocused) ? null : (
        <AssumptionField
          label="Monthly income"
          addon={currencySymbol(currency, locale)}
          shown={amountText(currency, assumptions.monthlyIncomeMinor)}
          {...(forecast === null || basisIncome === null
            ? {}
            : {
                placeholder: hidden ? hiddenAmount : forecastAmountText(basisIncome, forecast.currency, locale),
                description: `Leave empty to use your average income, ${shown(basisIncome, forecast.currency)} a month.`,
              })}
          read={readAmount(currency, 'monthlyIncomeMinor')}
          onChange={change}
          onFocusChange={setIncomeFocused}
        />
      )}
      <AssumptionField
        label="Investment return per year"
        addon="%"
        shown={showReturn(assumptions.investmentReturn, decimal)}
        read={(text) => {
          const parsed = parseReturnInput(text);
          if ('problem' in parsed) return { message: returnMessage };
          return { change: parsed.value === assumptions.investmentReturn ? null : { investmentReturn: parsed.value } };
        }}
        onChange={change}
      />
      {currency === null ? null : (
        <AssumptionField
          label="Warn when cash falls below"
          addon={currencySymbol(currency, locale)}
          shown={amountText(currency, assumptions.cashWarningMinor)}
          read={readAmount(currency, 'cashWarningMinor')}
          onChange={change}
        />
      )}
    </>
  );
}

interface AssumptionFieldProps {
  readonly label: string;
  /** The unit after the value: a currency symbol or `%`. */
  readonly addon: string;
  /** The stored value as the field writes it. */
  readonly shown: string;
  readonly placeholder?: string;
  readonly description?: string;
  /** The change the typed text makes (`null`: none), or what to tell the user. */
  readonly read: (text: string) => FieldReading;
  readonly onChange: (change: Partial<Assumptions>, options: AssumptionChangeOptions) => void;
  readonly onFocusChange?: (focused: boolean) => void;
}

/** One assumption typed as text: saved on blur and Enter when it changed. */
function AssumptionField({ label, addon, shown, placeholder, description, read, onChange, onFocusChange }: AssumptionFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const descriptionId = `${id}-description`;
  const [text, setText] = useState(shown);
  const [showing, setShowing] = useState(shown);
  const [problem, setProblem] = useState<string | null>(null);
  /** The text whose save failed, while it is still in the field: leaving the field does not send it again. */
  const [failedText, setFailedText] = useState<string | null>(null);
  /** Counts typing and saves: a failure of an earlier save no longer speaks for the field. */
  const attempt = useRef(0);
  /** This field's last save and the change it sends, while it has not answered: leaving the field does not send it twice. */
  const sending = useRef<{ readonly save: number; readonly change: string } | null>(null);
  // Adjusting state while rendering: a saved or reread value replaces what was typed, unless its save failed.
  if (shown !== showing) {
    setShowing(shown);
    if (failedText === null) {
      setText(shown);
      setProblem(null);
    }
  }

  const commit = () => {
    const reading = read(text);
    if ('message' in reading) {
      setProblem(reading.message);
      return;
    }
    const next = reading.change;
    const change = next === null ? null : JSON.stringify(next);
    // The same change is still being saved and nothing was typed since: its answer still speaks for the field.
    if (change !== null && sending.current?.change === change && sending.current.save === attempt.current) return;
    setProblem(null);
    setFailedText(null);
    if (next === null) {
      setText(shown);
      return;
    }
    attempt.current += 1;
    const save = attempt.current;
    sending.current = { save, change: JSON.stringify(next) };
    const typed = text;
    // The stored value comes back in the cache; the field keeps what was typed, to correct or send again with Enter.
    onChange(next, {
      onFailure: (error) => {
        if (attempt.current !== save) return;
        setText(typed);
        setFailedText(typed);
        setProblem(messageFor(reasonOf(error)));
      },
      onSettled: () => {
        if (sending.current?.save === save) sending.current = null;
      },
    });
  };
  const onBlur = () => {
    onFocusChange?.(false);
    if (failedText !== null && text === failedText) return;
    commit();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    commit();
  };
  const describedBy = [problem === null ? null : errorId, description === undefined ? null : descriptionId].filter(Boolean).join(' ');

  return (
    <Field data-invalid={problem !== null || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          placeholder={placeholder}
          onChange={(event) => {
            setText(event.target.value);
            setFailedText(null);
            attempt.current += 1;
          }}
          onFocus={() => onFocusChange?.(true)}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          aria-invalid={problem === null ? undefined : true}
          aria-describedby={describedBy === '' ? undefined : describedBy}
        />
        <InputGroupAddon align="inline-end">{addon}</InputGroupAddon>
      </InputGroup>
      {problem === null ? null : <FieldError id={errorId}>{problem}</FieldError>}
      {description === undefined ? null : <FieldDescription id={descriptionId}>{description}</FieldDescription>}
    </Field>
  );
}

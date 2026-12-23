import { useId } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useAssumptionChange } from '@/lib/forecast-assumption-change';
import { monthsText } from '@/lib/forecast-figures';
import { type ReadyForecast, useForecastAssumptions } from '@/lib/forecast-reads';
import { useShownAmount } from '@/lib/shown-amount';
import { UpdateForecast } from './UpdateForecast';

// The panel's spending basis: Automatic with what makes its cash forecast,
// then one choice card per average with its spending a month, or the months it
// still needs. The checked card is Automatic or the average the figures use,
// which falls back to a shorter one while the stored basis lacks history; a
// choice saves the stored basis. Under Automatic, the user can have the model
// forecast again.

type Average = ReadyForecast['basis'];
type Choice = ReadyForecast['assumptions']['spendingBasis'];

const averageLabels: Readonly<Record<Average, string>> = {
  lastMonth: 'Last month',
  '3m': 'Average of the last 3 months',
  '12m': 'Average of the last 12 months',
};

/** The complete months each average needs. */
const averageMonths: Readonly<Record<Average, number>> = { lastMonth: 1, '3m': 3, '12m': 12 };

const isChoice = (value: string): value is Choice => value === 'automatic' || Object.hasOwn(averageLabels, value);

/** What makes the cash forecast under Automatic: the model, or else the longest average the history fills. */
function automaticLine({ cash, bases, basis }: ReadyForecast): string {
  if (cash.method === 'model') return `Model from ${monthsText(cash.historyMonths)} of balances`;
  const available = bases.filter((entry) => entry.available).map((entry) => entry.basis);
  const [longest = basis] = available.sort((a, b) => averageMonths[b] - averageMonths[a]);
  return averageLabels[longest];
}

export function SpendingBasisField({ forecast }: { readonly forecast: ReadyForecast }) {
  const inForecast = forecast.assumptions.spendingBasis;
  const stored = useForecastAssumptions().data?.spendingBasis ?? inForecast;
  const { change, error } = useAssumptionChange();
  const shown = useShownAmount();
  // A choice not yet in the forecast's answer shows at once; otherwise Automatic or the average the figures use.
  const checked = stored === 'automatic' || stored !== inForecast ? stored : forecast.basis;

  return (
    <>
      {error === null ? null : <FailureAlert message={messageFor(reasonOf(error))} />}
      <RadioGroup
        aria-label="Spending basis"
        value={checked}
        onValueChange={(value) => {
          if (isChoice(value)) change({ spendingBasis: value }, { base: forecast.assumptions });
        }}
      >
        <BasisCard value="automatic" title="Automatic" line={automaticLine(forecast)} />
        {forecast.bases.map(({ basis, available, spendingMinor }) => (
          <BasisCard
            key={basis}
            value={basis}
            title={averageLabels[basis]}
            line={
              available && spendingMinor !== null
                ? `${shown(spendingMinor, forecast.currency)} per month`
                : `Needs ${averageMonths[basis]} complete ${averageMonths[basis] === 1 ? 'month' : 'months'}`
            }
            disabled={!available}
          />
        ))}
      </RadioGroup>
      {checked === 'automatic' ? <UpdateForecast /> : null}
    </>
  );
}

interface BasisCardProps {
  readonly value: Choice;
  readonly title: string;
  readonly line: string;
  readonly disabled?: boolean;
}

function BasisCard({ value, title, line, disabled = false }: BasisCardProps) {
  const id = useId();
  return (
    <FieldLabel htmlFor={id}>
      <Field orientation="horizontal" data-disabled={disabled || undefined}>
        <RadioGroupItem value={value} id={id} disabled={disabled} aria-labelledby={`${id}-title`} aria-describedby={`${id}-line`} />
        <FieldContent>
          <FieldTitle id={`${id}-title`}>{title}</FieldTitle>
          <FieldDescription id={`${id}-line`}>
            <span className="tabular-nums">{line}</span>
          </FieldDescription>
        </FieldContent>
      </Field>
    </FieldLabel>
  );
}

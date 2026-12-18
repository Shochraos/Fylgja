import { useId } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useAssumptionChange } from '@/lib/forecast-assumption-change';
import { type Assumptions, type ReadyForecast, useForecastAssumptions } from '@/lib/forecast-reads';
import { useShownAmount } from '@/lib/shown-amount';

// The panel's spending basis: one choice card per basis with its spending a
// month, or the months it still needs. The checked card is the basis the
// figures use, which falls back to a shorter one while the stored basis lacks
// history; a choice saves the stored basis.

type Basis = Assumptions['spendingBasis'];

const basisLabels: Readonly<Record<Basis, string>> = {
  lastMonth: 'Last month',
  '3m': 'Average of the last 3 months',
  '12m': 'Average of the last 12 months',
};

/** The complete months each basis averages. */
const basisMonths: Readonly<Record<Basis, number>> = { lastMonth: 1, '3m': 3, '12m': 12 };

const isBasis = (value: string): value is Basis => Object.hasOwn(basisLabels, value);

export function SpendingBasisField({ forecast }: { readonly forecast: ReadyForecast }) {
  const stored = useForecastAssumptions().data?.spendingBasis;
  const { change, error } = useAssumptionChange();
  const shown = useShownAmount();
  const id = useId();
  // A choice not yet in the forecast's answer shows at once; otherwise the basis the figures use.
  const checked = stored !== undefined && stored !== forecast.assumptions.spendingBasis ? stored : forecast.basis;

  return (
    <>
      {error === null ? null : <FailureAlert message={messageFor(reasonOf(error))} />}
      <RadioGroup
        aria-label="Spending basis"
        value={checked}
        onValueChange={(value) => {
          if (isBasis(value)) change({ spendingBasis: value }, { base: forecast.assumptions });
        }}
      >
        {forecast.bases.map(({ basis, available, spendingMinor }) => {
          const itemId = `${id}-${basis}`;
          const months = basisMonths[basis];
          const figure =
            available && spendingMinor !== null
              ? `${shown(spendingMinor, forecast.currency)} per month`
              : `Needs ${months} complete ${months === 1 ? 'month' : 'months'}`;
          return (
            <FieldLabel key={basis} htmlFor={itemId}>
              <Field orientation="horizontal" data-disabled={!available || undefined}>
                <RadioGroupItem
                  value={basis}
                  id={itemId}
                  disabled={!available}
                  aria-labelledby={`${itemId}-title`}
                  aria-describedby={`${itemId}-figure`}
                />
                <FieldContent>
                  <FieldTitle id={`${itemId}-title`}>{basisLabels[basis]}</FieldTitle>
                  <FieldDescription id={`${itemId}-figure`}>
                    <span className="tabular-nums">{figure}</span>
                  </FieldDescription>
                </FieldContent>
              </Field>
            </FieldLabel>
          );
        })}
      </RadioGroup>
    </>
  );
}

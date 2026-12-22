import { Field, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

interface ChoiceFieldProps<V extends string> {
  readonly id: string;
  readonly legend: string;
  /** The choices offered, in order. */
  readonly labels: Readonly<Partial<Record<V, string>>>;
  readonly value: V;
  readonly onChange: (value: V) => void;
}

/** Choice cards side by side under a legend. */
export function ChoiceField<V extends string>({ id, legend, labels, value, onChange }: ChoiceFieldProps<V>) {
  const legendId = `${id}-legend`;
  const values = Object.keys(labels) as V[];
  return (
    <FieldSet>
      <FieldLegend id={legendId} variant="label">
        {legend}
      </FieldLegend>
      <RadioGroup
        aria-labelledby={legendId}
        value={value}
        onValueChange={(next) => {
          if (Object.hasOwn(labels, next)) onChange(next as V);
        }}
        className="grid-cols-2"
      >
        {values.map((choice) => (
          <FieldLabel key={choice} htmlFor={`${id}-${choice}`}>
            <Field orientation="horizontal">
              <RadioGroupItem value={choice} id={`${id}-${choice}`} />
              <FieldTitle>{labels[choice]}</FieldTitle>
            </Field>
          </FieldLabel>
        ))}
      </RadioGroup>
    </FieldSet>
  );
}

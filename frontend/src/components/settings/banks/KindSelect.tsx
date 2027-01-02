import { FullText } from '@/components/FullText';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { KindOption } from '@/lib/account-kinds';

interface KindSelectProps<K extends string> {
  /** The trigger's id, for the field's label. */
  readonly id: string;
  readonly options: readonly KindOption<K>[];
  readonly value: K | undefined;
  readonly onChange: (kind: K) => void;
  /** The id of the field's error, while it shows one. */
  readonly errorId?: string | undefined;
}

/** A choice of account kind; without a value it asks for one. */
export function KindSelect<K extends string>({ id, options, value, onChange, errorId }: KindSelectProps<K>) {
  const byValue = (chosen: string) => options.find((option) => option.value === chosen)?.value;
  return (
    <Select
      // An empty value shows the placeholder.
      value={value ?? ''}
      onValueChange={(chosen) => {
        const kind = byValue(chosen);
        if (kind !== undefined) onChange(kind);
      }}
    >
      <SelectTrigger id={id} className="w-full" aria-invalid={errorId === undefined ? undefined : true} aria-describedby={errorId}>
        <FullText>
          <SelectValue placeholder="Choose a kind" />
        </FullText>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

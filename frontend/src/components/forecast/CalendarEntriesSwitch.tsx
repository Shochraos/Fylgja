import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { CalendarEntriesMode } from '@/lib/calendar-entries';

const modes: readonly { readonly mode: CalendarEntriesMode; readonly label: string }[] = [
  { mode: 'recurring', label: 'Recurring' },
  { mode: 'all', label: 'All' },
];

interface CalendarEntriesSwitchProps {
  readonly mode: CalendarEntriesMode;
  readonly onMode: (mode: CalendarEntriesMode) => void;
}

/** Whether the calendar shows the monthly entries only or every booking. */
export function CalendarEntriesSwitch({ mode, onMode }: CalendarEntriesSwitchProps) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Calendar entries"
      value={mode}
      onValueChange={(next) => {
        // A single toggle group answers "" when the pressed item is pressed again; the choice stays.
        const picked = modes.find((option) => option.mode === next);
        if (picked !== undefined) onMode(picked.mode);
      }}
    >
      {modes.map(({ mode: option, label }) => (
        <ToggleGroupItem key={option} value={option}>
          {label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

import { TargetIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { FullText } from '@/components/FullText';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { Goal } from '@/lib/goal-reads';
import { cn } from '@/lib/utils';
import { GoalCombobox } from './GoalCombobox';

// A booked row's goal control: the goal's name, or a small dashed icon button.
// It opens the goals that take the row. A row without a goal that none takes
// has no control.

interface GoalPickerProps {
  /** The row as the picker's name gives it: "Pizzeria Beispiel, 6 Nov". */
  readonly row: string;
  /** The row's goal, which may be archived by now. */
  readonly goal: Goal | undefined;
  /** The goals that take the row. */
  readonly goals: readonly Goal[];
  /** A goal, or `null` for Remove from goal. */
  readonly onPick: (goal: Goal | null) => void;
  /** Taking the row off its goal took the control away, and the focus with it. */
  readonly onGone: () => void;
}

export function GoalPicker(props: GoalPickerProps) {
  return props.goal === undefined && props.goals.length === 0 ? null : <PickerPopover {...props} />;
}

function PickerPopover({ row, goal, goals, onPick, onGone }: GoalPickerProps) {
  const [open, setOpen] = useState(false);
  // The list keeps the goal it opened with: a pick shows in the row at once, and the list must not change while it fades out.
  const [opened, setOpened] = useState<Goal | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setOpened(goal);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={trigger}
          type="button"
          aria-label={goal === undefined ? `Add ${row} to a goal` : `Goal of ${row}: ${goal.name}. Change`}
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap transition-colors duration-150 pointer-coarse:h-11',
            goal === undefined
              ? 'w-7 justify-center border-dashed border-input text-muted-foreground hover:border-ring hover:text-foreground pointer-coarse:w-11'
              : 'max-w-40 bg-card px-2 hover:bg-accent hover:text-accent-foreground pointer-coarse:px-3',
          )}
        >
          <TargetIcon aria-hidden="true" strokeWidth={1.75} className="size-3.5 shrink-0 text-muted-foreground" />
          {goal === undefined ? null : <FullText>{goal.name}</FullText>}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="w-60 p-0"
        onCloseAutoFocus={(event) => {
          if (trigger.current !== null) return;
          event.preventDefault();
          onGone();
        }}
      >
        <GoalCombobox
          goals={goals}
          current={opened}
          onPick={(picked) => {
            setOpen(false);
            onPick(picked);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

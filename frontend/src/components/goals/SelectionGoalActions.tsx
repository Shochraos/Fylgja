import { TargetIcon, XIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { Goal } from '@/lib/goal-reads';
import { type GoalTagging, goalsFor, type TaggableBooking } from '@/lib/goal-tagging';
import { GoalCombobox } from './GoalCombobox';

interface SelectionGoalActionsProps {
  readonly tagging: GoalTagging;
  /** The ticked bookings as the API last answered them, so no button goes while its own write runs. */
  readonly bookings: readonly TaggableBooking[];
  /** A write on every ticked booking went through. */
  readonly onDone: () => void;
}

/** The selection bar's "Set goal", with the goals that take every ticked row, and "Remove from goal". */
export function SelectionGoalActions({ tagging, bookings, onDone }: SelectionGoalActionsProps) {
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const goals = goalsFor(tagging.goals, bookings);
  const none = goals.length === 0;
  const inactive = none || tagging.busy;
  const tag = async (goal: Goal | null) => {
    setOpen(false);
    if (await tagging.tag(bookings, goal)) onDone();
  };
  return (
    <>
      {/* While the button is inactive nothing opens the list, so it cannot pop up later. */}
      <Popover open={open && !inactive} onOpenChange={(next) => setOpen(inactive ? false : next)}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" aria-disabled={inactive} aria-describedby={none ? reasonId : undefined}>
            <TargetIcon aria-hidden="true" strokeWidth={1.75} />
            Set goal
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-60 p-0">
          <GoalCombobox goals={goals} current={undefined} onPick={(goal) => void tag(goal)} />
        </PopoverContent>
      </Popover>
      {none ? (
        <span id={reasonId} className="sr-only">
          No goal fits all selected bookings
        </span>
      ) : null}
      {bookings.some(({ goal }) => goal !== null) ? (
        <Button variant="outline" size="sm" aria-disabled={tagging.busy} onClick={() => void tag(null)}>
          <XIcon aria-hidden="true" strokeWidth={1.75} />
          Remove from goal
        </Button>
      ) : null}
    </>
  );
}

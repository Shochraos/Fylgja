import { TargetIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { FullText } from '@/components/FullText';
import { Button } from '@/components/ui/button';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import type { Goal } from '@/lib/goal-reads';
import { useLocale } from '@/lib/locale';

// The goal list inside a row's popover or the selection bar's: type to filter,
// pick to tag, the current goal checked. "Remove from goal" is a button under
// the list, and stands alone when no goal takes the row.

interface GoalComboboxProps {
  /** The goals to choose from, in the order they are listed. */
  readonly goals: readonly Goal[];
  /** The row's goal, checked and highlighted first; `undefined` for none and in the selection bar. */
  readonly current: Goal | undefined;
  /** A goal, or `null` for Remove from goal. */
  readonly onPick: (goal: Goal | null) => void;
}

export function GoalCombobox({ goals, current, onPick }: GoalComboboxProps) {
  return (
    <div>
      {goals.length === 0 ? null : <GoalList goals={goals} current={current} onPick={onPick} />}
      {current === undefined ? null : (
        <div className="p-1 not-first:border-t">
          <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => onPick(null)}>
            <XIcon aria-hidden="true" strokeWidth={1.75} />
            Remove from goal
          </Button>
        </div>
      )}
    </div>
  );
}

function GoalList({ goals, current, onPick }: GoalComboboxProps) {
  const locale = useLocale();
  const [search, setSearch] = useState('');
  const text = search.trim();
  const needle = text.toLocaleLowerCase(locale);
  const matches = goals.filter(({ name }) => name.toLocaleLowerCase(locale).includes(needle));
  return (
    <Command shouldFilter={false} loop label="Find a goal" {...(current === undefined ? {} : { defaultValue: current.id })}>
      <CommandInput value={search} onValueChange={setSearch} placeholder="Find a goal" />
      <CommandList label="Goals">
        {matches.length === 0 ? (
          <p className="px-2 py-3 text-center text-sm wrap-anywhere text-muted-foreground">No goal called “{text}”</p>
        ) : (
          <CommandGroup>
            {matches.map((goal) => (
              <CommandItem key={goal.id} value={goal.id} data-checked={goal.id === current?.id} onSelect={() => onPick(goal)}>
                <TargetIcon aria-hidden="true" strokeWidth={1.75} />
                <FullText>{goal.name}</FullText>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}

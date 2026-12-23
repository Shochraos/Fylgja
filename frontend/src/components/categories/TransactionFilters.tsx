import { SearchIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { TransactionFilter, TransactionsPage } from '@/lib/category-reads';

// The transactions table's search and filter. The search sends its text once
// typing pauses for 300 ms; the filter is one of All, No category, Automatic
// and Pending, each with the number of entries it would list (ruling 3).

/** How long typing must pause before the search text is sent. */
export const searchPause = 300;

const filters: readonly { readonly value: TransactionFilter; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'uncategorized', label: 'No category' },
  { value: 'automatic', label: 'Automatic' },
  { value: 'pending', label: 'Pending' },
];

interface TransactionFiltersProps {
  /** The search text last sent. */
  readonly search: string;
  readonly onSearch: (search: string) => void;
  readonly filter: TransactionFilter;
  readonly onFilter: (filter: TransactionFilter) => void;
  /** The counts of the latest answer; none while the first one loads. */
  readonly counts: TransactionsPage['counts'] | undefined;
}

export function TransactionFilters({ search, onSearch, filter, onFilter, counts }: TransactionFiltersProps) {
  const [text, setText] = useState(search);
  // The latest callback, so a pending send never calls one from an older render.
  const send = useRef(onSearch);
  send.current = onSearch;

  useEffect(() => {
    if (text === search) return;
    const timer = window.setTimeout(() => send.current(text), searchPause);
    return () => window.clearTimeout(timer);
  }, [text, search]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <InputGroup className="@2xl/card:max-w-64">
        <InputGroupAddon>
          <SearchIcon aria-hidden="true" strokeWidth={1.75} />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          aria-label="Search transactions"
          placeholder="Search payee or text"
          autoComplete="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </InputGroup>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={0}
        pairs
        aria-label="Show"
        value={filter}
        onValueChange={(next) => {
          // A single toggle group answers "" when the pressed item is pressed again; the filter stays.
          const chosen = filters.find(({ value }) => value === next);
          if (chosen !== undefined) onFilter(chosen.value);
        }}
        className="w-full *:flex-1 @xl/card:w-fit @xl/card:*:flex-none"
      >
        {filters.map(({ value, label }) => (
          <ToggleGroupItem key={value} value={value}>
            {label} {counts === undefined ? null : <span className="text-xs">{counts[value]}</span>}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

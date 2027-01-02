import { PlusIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { FullText } from '@/components/FullText';
import { Button } from '@/components/ui/button';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command';
import type { Category } from '@/lib/category-reads';
import { useLocale } from '@/lib/locale';
import { CategoryMark } from './CategoryMark';

// The category list inside a picker's popover or the bulk bar's: type to
// filter, pick to assign, the current category checked; "Create “<text>”"
// when nothing matches. The user's categories come first by name, then
// Transfer; Uncategorized is the "Remove category" button under the list,
// offered only for a row that has a category (not in the bulk bar).

interface CategoryComboboxProps {
  readonly categories: readonly Category[];
  /** The row's category ID (`null` for none), checked and highlighted first; `undefined` in the bulk bar. */
  readonly current?: string | null;
  /** A category, or `null` for Remove category. */
  readonly onPick: (category: Category | null) => void;
  /** The trimmed search text, to add as a category. */
  readonly onCreate: (name: string) => void;
}

const createValue = 'create-category';

export function CategoryCombobox({ categories, current, onPick, onCreate }: CategoryComboboxProps) {
  const locale = useLocale();
  const [search, setSearch] = useState('');
  const text = search.trim();
  const needle = text.toLocaleLowerCase(locale);
  const matches = (category: Category) => category.name.toLocaleLowerCase(locale).includes(needle);
  const own = categories
    .filter((category) => category.builtIn === null && matches(category))
    .sort((a, b) => a.name.localeCompare(b.name, locale, { sensitivity: 'base' }));
  const builtIn = categories.filter((category) => category.builtIn === 'transfer' && matches(category));
  const noMatch = text !== '' && own.length === 0 && builtIn.length === 0;

  const item = (category: Category) => (
    <CommandItem key={category.id} value={category.id} data-checked={category.id === current} onSelect={() => onPick(category)}>
      <CategoryMark category={category} />
      <FullText>{category.name}</FullText>
    </CommandItem>
  );

  return (
    <Command
      shouldFilter={false}
      loop
      label="Find or create a category"
      {...(current === undefined || current === null ? {} : { defaultValue: current })}
    >
      <CommandInput value={search} onValueChange={setSearch} placeholder="Find or create a category" />
      <CommandList label="Categories">
        {noMatch ? (
          <div className="p-1">
            <p className="px-2 py-3 text-center text-sm text-muted-foreground">No category called “{text}”</p>
            <CommandItem value={createValue} onSelect={() => onCreate(text)}>
              <PlusIcon aria-hidden="true" strokeWidth={1.75} />
              Create “{text}”
            </CommandItem>
          </div>
        ) : null}
        {own.length === 0 ? null : <CommandGroup>{own.map(item)}</CommandGroup>}
        {own.length === 0 || builtIn.length === 0 ? null : <CommandSeparator />}
        {builtIn.length === 0 ? null : <CommandGroup>{builtIn.map(item)}</CommandGroup>}
      </CommandList>
      {current === undefined || current === null ? null : (
        <div className="border-t p-1">
          <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => onPick(null)}>
            <XIcon aria-hidden="true" strokeWidth={1.75} />
            Remove category
          </Button>
        </div>
      )}
    </Command>
  );
}

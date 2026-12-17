import { PlusIcon, RepeatIcon } from 'lucide-react';
import { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { categorySwatch } from '@/lib/category-colours';
import type { Category } from '@/lib/category-reads';
import { cn } from '@/lib/utils';
import { CategoryCombobox } from './CategoryCombobox';

// A booked row's category control: the assigned category as a colour dot
// and its name, or a dashed "Add category". It opens the category combobox.

/** A category's mark: its colour dot, or Transfer's icon, in one slot so names line up. */
export function CategoryMark({ category }: { readonly category: Category }) {
  return (
    <span aria-hidden="true" className="inline-flex size-3.5 shrink-0 items-center justify-center">
      {category.builtIn === 'transfer' ? (
        <RepeatIcon strokeWidth={1.75} className="size-3.5 text-muted-foreground" />
      ) : (
        <span className={cn('size-2 rounded-full', categorySwatch(category.colour))} />
      )}
    </span>
  );
}

interface CategoryPickerProps {
  /** The booking's ID, so the card can find the picker again (focus after Undo). */
  readonly booking: string;
  /** The row as the picker's name gives it: "Pizzeria Beispiel, 6 Nov". */
  readonly row: string;
  readonly category: Category | undefined;
  readonly categories: readonly Category[];
  /** A category, or `null` for Remove category. */
  readonly onPick: (category: Category | null) => void;
  readonly onCreate: (name: string) => void;
}

export function CategoryPicker({ booking, row, category, categories, onPick, onCreate }: CategoryPickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-booking={booking}
          aria-label={category === undefined ? `Add a category to ${row}` : `Category of ${row}: ${category.name}. Change`}
          className={cn(
            'inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors duration-150 pointer-coarse:h-11 pointer-coarse:px-3',
            category === undefined
              ? 'border-dashed border-input text-muted-foreground hover:border-ring hover:text-foreground'
              : 'bg-card hover:bg-accent hover:text-accent-foreground',
          )}
        >
          {category === undefined ? (
            <>
              <PlusIcon aria-hidden="true" strokeWidth={1.75} className="size-3.5 shrink-0" />
              Add category
            </>
          ) : (
            <>
              <CategoryMark category={category} />
              <span className="truncate">{category.name}</span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-0">
        <CategoryCombobox
          categories={categories}
          current={category?.id ?? null}
          onPick={(picked) => {
            setOpen(false);
            onPick(picked);
          }}
          onCreate={(name) => {
            setOpen(false);
            onCreate(name);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

import { CheckIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { automaticSource, type BookedEntry, type Category } from '@/lib/category-reads';
import { CategoryPicker } from './CategoryPicker';
import { SuggestionChip } from './SuggestionChip';

// What a booked row shows of its category: the picker; for a category that
// Fylgja set, a badge and Confirm behind it; for a suggestion, its chip before
// it. The place around it decides how the two groups stand. In the column a
// long name is cut off, so the description keeps a readable width.

interface CategoryCellProps {
  readonly entry: BookedEntry;
  /** The row as its controls name it: "Pizzeria Beispiel, 6 Nov". */
  readonly row: string;
  readonly categories: readonly Category[];
  /** A write on the row's category runs. */
  readonly busy: boolean;
  /** A category, picked or accepted, or `null` for Remove category. */
  readonly onPick: (category: Category | null) => void;
  readonly onCreate: (name: string) => void;
  readonly onConfirm: () => void;
}

export function CategoryCell({ entry, row, categories, busy, onPick, onCreate, onConfirm }: CategoryCellProps) {
  const category = categories.find(({ id }) => id === entry.categoryId);
  // A category deleted a moment ago can still be suggested.
  const suggestion = category === undefined ? categories.find(({ id }) => id === entry.suggestedCategoryId) : undefined;
  return (
    <>
      <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 @2xl/card:max-w-44 @5xl/card:max-w-64">
        {suggestion === undefined ? null : (
          <SuggestionChip row={row} category={suggestion} busy={busy} onAccept={() => onPick(suggestion)} />
        )}
        <CategoryPicker
          booking={entry.id}
          row={row}
          category={category}
          suggested={suggestion !== undefined}
          categories={categories}
          onPick={onPick}
          onCreate={onCreate}
        />
      </span>
      {category === undefined || automaticSource(entry.categorySource) === undefined ? null : (
        <span className="inline-flex items-center gap-1.5">
          <Badge variant="outline">Automatic</Badge>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className="size-7"
            aria-label={`Confirm ${category.name} for ${row}`}
            aria-disabled={busy}
            onClick={onConfirm}
          >
            <CheckIcon aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          </Button>
        </span>
      )}
    </>
  );
}

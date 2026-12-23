import type { Category } from '@/lib/category-reads';
import { cn } from '@/lib/utils';
import { CategoryMark } from './CategoryMark';

interface SuggestionChipProps {
  /** The booking's ID where the chip is the row's only control, so the card can find it again; the picker carries it otherwise. */
  readonly booking?: string;
  /** The row as the chip's name gives it: "Pizzeria Beispiel, 6 Nov". */
  readonly row: string;
  /** The suggested category. */
  readonly category: Category;
  /** A write on the row runs: the chip keeps the focus and does nothing. */
  readonly busy: boolean;
  readonly onAccept: () => void;
}

/** A suggested category as a dashed chip with a question mark; a click accepts it. */
export function SuggestionChip({ booking, row, category, busy, onAccept }: SuggestionChipProps) {
  return (
    <button
      type="button"
      data-booking={booking}
      aria-label={`Move ${row} to ${category.name}`}
      aria-disabled={busy || undefined}
      onClick={busy ? undefined : onAccept}
      className={cn(
        'inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md border border-dashed border-input px-2 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 pointer-coarse:h-11 pointer-coarse:px-3',
        busy ? 'opacity-50' : 'hover:border-ring hover:text-foreground',
      )}
    >
      <CategoryMark category={category} />
      {/* The question mark stays when the name is cut off. */}
      <span className="flex min-w-0">
        <span title={category.name} className="truncate">
          {category.name}
        </span>
        ?
      </span>
    </button>
  );
}

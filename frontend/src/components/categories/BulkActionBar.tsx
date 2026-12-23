import { CheckIcon, TagsIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { Category } from '@/lib/category-reads';
import { CategoryCombobox } from './CategoryCombobox';

// Shown while rows are selected: how many, "Set category" with the same
// category list (no Remove), "Confirm" for automatic categories, what else the
// card does with the rows, and "Clear selection".

interface BulkActionBarProps {
  readonly count: number;
  readonly categories: readonly Category[];
  /** An assignment is running: Set category and Confirm wait for it. */
  readonly busy: boolean;
  readonly onPick: (category: Category) => void;
  readonly onCreate: (name: string) => void;
  /** Confirms the automatic categories among the rows; `null` when no row has one. */
  readonly onConfirm: (() => void) | null;
  readonly onClear: () => void;
  /** More actions on the selected rows, after those on their categories. */
  readonly children?: ReactNode;
}

export function BulkActionBar({ count, categories, busy, onPick, onCreate, onConfirm, onClear, children }: BulkActionBarProps) {
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-label="Selection"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-accent px-3 py-2 text-accent-foreground"
    >
      <span className="text-sm font-medium tabular-nums">{count} selected</span>
      {/* While the write runs nothing opens the list, so it cannot pop up once the write ends. */}
      <Popover open={open && !busy} onOpenChange={(next) => setOpen(busy ? false : next)}>
        <PopoverTrigger asChild>
          <Button size="sm" aria-disabled={busy}>
            <TagsIcon aria-hidden="true" strokeWidth={1.75} />
            Set category
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-60 p-0">
          <CategoryCombobox
            categories={categories}
            onPick={(picked) => {
              setOpen(false);
              if (picked !== null) onPick(picked);
            }}
            onCreate={(name) => {
              setOpen(false);
              onCreate(name);
            }}
          />
        </PopoverContent>
      </Popover>
      {onConfirm === null ? null : (
        <Button variant="outline" size="sm" aria-disabled={busy} onClick={onConfirm}>
          <CheckIcon aria-hidden="true" strokeWidth={1.75} />
          Confirm
        </Button>
      )}
      {children}
      <Button variant="ghost" size="sm" onClick={onClear}>
        Clear selection
      </Button>
    </section>
  );
}

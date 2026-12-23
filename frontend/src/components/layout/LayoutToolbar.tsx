import { PlusIcon } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import type { Announcement } from '@/lib/card-layout/use-layout-editor';

// The bar above the grid in edit mode. It stays under the header while the
// page scrolls and holds the live region that names every edit.

interface LayoutToolbarProps {
  readonly announcement: Announcement | null;
  /** Opens Add card; `null` while the page has no card left to add, which leaves the button out. */
  readonly onAdd: (() => void) | null;
  readonly onReset: () => void;
  readonly onCancel: () => void;
  readonly onDone: () => void;
}

export function LayoutToolbar({ announcement, onAdd, onReset, onCancel, onDone }: LayoutToolbarProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="sticky top-16 z-20 flex flex-wrap items-center gap-2 rounded-xl border bg-background py-2 pr-2 pl-4 shadow-sm"
    >
      <h2 id={titleId} className="mr-auto text-sm font-medium">
        Editing layout
      </h2>
      {/* On a narrow page Cancel and Done stay beside the title and the layout actions take the second row. */}
      <div className="order-last flex w-full flex-wrap items-center gap-2 @2xl/main:order-none @2xl/main:w-auto">
        {onAdd === null ? null : (
          <Button type="button" variant="outline" size="sm" data-layout-control="add" onClick={onAdd}>
            <PlusIcon aria-hidden="true" strokeWidth={1.75} />
            Add card
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onReset}>
          Reset layout
        </Button>
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" size="sm" data-layout-control="done" onClick={onDone}>
          Done
        </Button>
      </div>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement === null ? null : <span key={announcement.key}>{announcement.text}</span>}
      </div>
    </section>
  );
}

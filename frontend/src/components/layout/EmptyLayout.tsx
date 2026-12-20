import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader } from '@/components/ui/empty';

interface EmptyLayoutProps {
  /** Starts edit mode; absent in edit mode, where the toolbar's Add card fills the page. */
  readonly onEdit?: () => void;
  /** Edit mode cannot start now (a page reset runs). */
  readonly editUnavailable?: boolean;
}

/** A page whose layout shows no card. */
export function EmptyLayout({ onEdit, editUnavailable = false }: EmptyLayoutProps) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyDescription>No cards on this page.</EmptyDescription>
      </EmptyHeader>
      {onEdit === undefined ? null : (
        <EmptyContent>
          <Button type="button" variant="outline" size="sm" aria-disabled={editUnavailable} onClick={onEdit}>
            Edit layout
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}

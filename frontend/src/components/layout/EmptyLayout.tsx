import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty';

/** A page whose layout shows no card. Edit mode adds its "Edit layout" button here. */
export function EmptyLayout() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyDescription>No cards on this page.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

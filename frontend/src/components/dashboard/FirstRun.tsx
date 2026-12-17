import { LandmarkIcon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

interface FirstRunProps {
  /** Opens the Add bank dialog, which leads on to Choose accounts. */
  readonly onAddBank: () => void;
}

/** The dashboard while the user sees no item at all: one empty state in place of the cards. */
export function FirstRun({ onAddBank }: FirstRunProps) {
  return (
    <Empty>
      <EmptyMedia>
        <LandmarkIcon aria-hidden="true" strokeWidth={1.75} />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle role="heading" aria-level={2}>
          No bank connected yet
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" onClick={onAddBank}>
          <PlusIcon aria-hidden="true" strokeWidth={1.75} />
          Add bank
        </Button>
      </EmptyContent>
    </Empty>
  );
}

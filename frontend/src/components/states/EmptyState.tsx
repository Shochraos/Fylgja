import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

interface EmptyStateProps {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: string;
  /** Heading level of the title; 3 inside a card, 1 when the state is the whole page. */
  readonly level?: 1 | 2 | 3;
  readonly action?: ReactNode;
}

/** A region with nothing to show: what is missing, why, and what to do about it. */
export function EmptyState({ icon: Icon, title, description, level = 3, action }: EmptyStateProps) {
  return (
    <Empty>
      <EmptyMedia>
        <Icon aria-hidden="true" strokeWidth={1.75} />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle role="heading" aria-level={level}>
          {title}
        </EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action === undefined ? null : <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

import { Link } from '@tanstack/react-router';
import { LandmarkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

// The empty states the Categories page's cards share: a titled block with an
// icon, and the branch of a user without a bank account of their own (ruling 19).

interface EmptyBlockProps {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly children?: ReactNode;
}

export function EmptyBlock({ icon, title, description, children }: EmptyBlockProps) {
  return (
    <Empty>
      <EmptyMedia>{icon}</EmptyMedia>
      <EmptyHeader>
        <EmptyTitle role="heading" aria-level={3}>
          {title}
        </EmptyTitle>
        {description === undefined ? null : <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {children}
    </Empty>
  );
}

/** Items, but no bank account of the user's own: nothing to sum or list. */
export function NoOwnAccounts() {
  return (
    <EmptyBlock icon={<LandmarkIcon aria-hidden="true" strokeWidth={1.75} />} title="No bank accounts of your own">
      <EmptyContent>
        <Button asChild variant="outline" size="sm">
          <Link to="/settings/banks">Banks and sync</Link>
        </Button>
      </EmptyContent>
    </EmptyBlock>
  );
}

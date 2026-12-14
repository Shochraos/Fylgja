import type { LucideIcon } from 'lucide-react';
import { useId } from 'react';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { EmptyState } from './EmptyState';

interface PlaceholderCardProps {
  readonly heading: string;
  readonly description: string;
  readonly icon: LucideIcon;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
}

/** A titled card for a section whose content is not built yet, naming what will live there. */
export function PlaceholderCard({ heading, description, icon, emptyTitle, emptyDescription }: PlaceholderCardProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            {heading}
          </h2>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>
          <EmptyState icon={icon} title={emptyTitle} description={emptyDescription} />
        </CardContent>
      </Card>
    </section>
  );
}

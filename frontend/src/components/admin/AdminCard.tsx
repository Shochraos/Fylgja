import { type ReactNode, type Ref, useId } from 'react';
import { Card, CardHeader } from '@/components/ui/card';

interface AdminCardProps {
  readonly title: string;
  /** For a card whose dialogs return focus to its heading (`FocusReturnContext`). */
  readonly headingRef?: Ref<HTMLHeadingElement>;
  readonly children: ReactNode;
}

/** One titled card of the admin pages, a region named by its heading. */
export function AdminCard({ title, headingRef, children }: AdminCardProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-base leading-snug font-semibold outline-none">
            {title}
          </h2>
        </CardHeader>
        {children}
      </Card>
    </section>
  );
}

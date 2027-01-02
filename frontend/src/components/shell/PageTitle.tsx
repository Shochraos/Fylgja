import type { Ref } from 'react';
import { FullText } from '@/components/FullText';

interface PageTitleProps {
  readonly title: string;
  /** Makes the heading a focus target outside the tab order, for a page control that goes away with the focus on it. */
  readonly headingRef?: Ref<HTMLHeadingElement>;
}

/** The route's one `h1`, in the header. */
export function PageTitle({ title, headingRef }: PageTitleProps) {
  return headingRef === undefined ? (
    <h1 className="min-w-0 flex-1 px-1 text-xl font-semibold tracking-tight md:px-2">
      <FullText>{title}</FullText>
    </h1>
  ) : (
    <h1 ref={headingRef} tabIndex={-1} className="min-w-0 flex-1 px-1 text-xl font-semibold tracking-tight outline-none md:px-2">
      <FullText>{title}</FullText>
    </h1>
  );
}

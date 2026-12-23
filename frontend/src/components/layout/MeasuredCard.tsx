import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { cn } from '@/lib/utils';

interface MeasuredCardProps {
  readonly id: string;
  readonly children: ReactNode;
  /** Whether the card gap stands below the card. While the wide grid is edited, the card's bar stands in the gap above it instead. */
  readonly gapBelow: boolean;
  /** Whether the card follows its content; a card of a set height is not measured. */
  readonly followsContent: boolean;
  /** Called with the card's id and its height plus the gap, in whole pixels, whenever it changes. */
  readonly onHeight: (id: string, height: number) => void;
}

/**
 * A card with its vertical card gap, so the grid stacks cards one gap apart with a vertical margin of 0: at its natural
 * height, or filling the grid item while the card has a set height (`data-set-height` on the item). The first height is
 * read before the browser paints.
 */
export function MeasuredCard({ id, children, gapBelow, followsContent, onHeight }: MeasuredCardProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || !followsContent) return;
    // Rounded up: a fraction of a pixel more gap, never an overlap.
    const update = () => onHeight(id, Math.ceil(element.getBoundingClientRect().height));
    update();
    // At once rather than in a later task, so the grid moves the cards below a frame sooner.
    const observer = new ResizeObserver(() => flushSync(update));
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, followsContent, onHeight]);

  return (
    <div ref={ref} className={cn('set-height:h-full', gapBelow && 'pb-6 @xl/main:pb-8')}>
      <div className="relative set-height:flex set-height:h-full set-height:flex-col">{children}</div>
    </div>
  );
}

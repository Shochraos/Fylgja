import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

interface MeasuredCardProps {
  readonly id: string;
  readonly children: ReactNode;
  /** Called with the card's id and its content's height plus the gap below it, in whole pixels, whenever it changes. */
  readonly onHeight: (id: string, height: number) => void;
}

/**
 * A card's content at its natural height, with the vertical card gap as spacing below it, so the grid stacks cards
 * one gap apart with a vertical margin of 0. The first height is read before the browser paints.
 */
export function MeasuredCard({ id, children, onHeight }: MeasuredCardProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    // Rounded up: a fraction of a pixel more gap, never an overlap.
    const update = () => onHeight(id, Math.ceil(element.getBoundingClientRect().height));
    update();
    // At once rather than in a later task, so the grid moves the cards below a frame sooner.
    const observer = new ResizeObserver(() => flushSync(update));
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, onHeight]);

  return (
    <div ref={ref} className="pb-6 @xl/main:pb-8">
      {children}
    </div>
  );
}

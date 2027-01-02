import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { lastInputWasKey } from '@/lib/last-input';
import { cn } from '@/lib/utils';

// Text that is cut off where it has no room, with the full text in a tooltip:
// after the pointer has rested on it for a second, or at once when the keyboard
// focuses the control it stands in. Text that fits has no tooltip. Of several
// cut-off texts in one control, the focus shows the first.

const restMs = 1000;

const slot = 'full-text';

interface FullTextProps {
  readonly children: ReactNode;
  /** The lines the text may take before it is cut off. */
  readonly lines?: 1 | 2;
  readonly className?: string;
}

/** Whether the element hides a part of its text. Its own box rounds widths, so the text is measured itself. */
function isCutOff(element: HTMLElement): boolean {
  const text = document.createRange();
  text.selectNodeContents(element);
  const wider = text.getBoundingClientRect().width > element.getBoundingClientRect().width + 0.1;
  return wider || element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight + 1;
}

/** The control the text stands in or labels, with the element that holds its texts. */
function controlAround(element: HTMLElement): { readonly holder: HTMLElement; readonly control: HTMLElement } | null {
  const holder = element.closest<HTMLElement>('a[href], button, label');
  const control = holder instanceof HTMLLabelElement ? holder.control : holder;
  return holder === null || control === null ? null : { holder, control };
}

export function FullText({ children, lines = 1, className }: FullTextProps) {
  const element = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState('');

  const show = () => {
    if (element.current === null || !isCutOff(element.current)) return;
    // biome-ignore lint/performance/useDomNodeTextContent: a part that is hidden at this width does not belong in the tooltip.
    setFull(element.current.innerText);
    setOpen(true);
  };
  const showLatest = useRef(show);
  useEffect(() => {
    showLatest.current = show;
  });

  useEffect(() => {
    const around = element.current === null ? null : controlAround(element.current);
    if (around === null) return;
    const { holder, control } = around;
    const onFocus = () => {
      if (!lastInputWasKey()) return;
      const first = [...holder.querySelectorAll<HTMLElement>(`[data-slot="${slot}"]`)].find(isCutOff);
      if (first === element.current) showLatest.current();
    };
    const close = () => setOpen(false);
    control.addEventListener('focus', onFocus);
    control.addEventListener('blur', close);
    control.addEventListener('click', close);
    return () => {
      control.removeEventListener('focus', onFocus);
      control.removeEventListener('blur', close);
      control.removeEventListener('click', close);
    };
  }, []);

  return (
    // A provider of its own: the next text waits its full second too, also right after another tooltip.
    <TooltipProvider delayDuration={restMs} skipDelayDuration={0} disableHoverableContent>
      <Tooltip open={open} onOpenChange={(next) => (next ? show() : setOpen(false))}>
        <TooltipTrigger asChild>
          <span ref={element} data-slot={slot} className={cn('min-w-0', lines === 1 ? 'block truncate' : 'line-clamp-2', className)}>
            {children}
          </span>
        </TooltipTrigger>
        {/* Its arrow can reach under the pointer, which must not count as leaving the text. Important, because a modal dialog
            gives the layers over it the pointer back in their style attribute. */}
        <TooltipContent collisionPadding={8} className="pointer-events-none!">
          <span className="min-w-0 wrap-anywhere">{full}</span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

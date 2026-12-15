import { CheckIcon, CopyIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

interface CopyButtonProps {
  readonly text: string;
  /** What is copied, for the button's name: "Copy redirect URI". */
  readonly label: string;
}

const copiedFor = 2000;

/**
 * Copies `text` and says so for two seconds. Browsers offer the clipboard only
 * on https and localhost; elsewhere the button is left out and the text stays
 * selectable.
 */
export function CopyButton({ text, label }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), copiedFor);
    return () => clearTimeout(timer);
  }, [copied]);
  if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return null;
  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={`Copy ${label}`}
      onClick={() =>
        // A refused write (no permission, the page lost focus) leaves the button as it was.
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => undefined,
        )
      }
    >
      <Icon aria-hidden="true" strokeWidth={1.75} />
      <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
    </Button>
  );
}

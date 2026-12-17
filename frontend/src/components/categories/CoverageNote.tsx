import { TriangleAlertIcon } from 'lucide-react';
import { useLocale } from '@/lib/locale';
import type { Coverage } from '@/lib/spending-coverage';
import { type CoverageSubject, coverageText } from '@/lib/spending-labels';

// The warning under a partly synced period's figures: which days the totals
// (or the table's rows) cover. Nothing while the period is covered.

interface CoverageNoteProps {
  readonly coverage: Coverage;
  readonly today: string;
  /** The charts' totals (the default) or the table's rows. */
  readonly subject?: CoverageSubject;
}

export function CoverageNote({ coverage, today, subject = 'totals' }: CoverageNoteProps) {
  const locale = useLocale();
  const text = coverageText(coverage, locale, today, subject);
  if (text === null) return null;
  return (
    <p className="flex items-start gap-1.5 text-sm text-warning-foreground">
      <TriangleAlertIcon aria-hidden="true" strokeWidth={1.75} className="mt-0.5 size-4 shrink-0" />
      <span>{text}</span>
    </p>
  );
}
